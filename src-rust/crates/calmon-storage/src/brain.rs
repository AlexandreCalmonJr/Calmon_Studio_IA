//! Repositório do domínio `brain` (Fase 4, Lote T).
//!
//! Espelha as partes de `server/brain/brainRouter.ts` migradas para o Axum:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`BrainRepository::list_brain_profiles`] | `GET /brain/profiles` |
//! | [`BrainRepository::list_mcp_servers`] | `GET /brain/mcp/servers` |
//! | [`BrainRepository::update_identity`] | `PATCH /brain/identity` |
//! | [`BrainRepository::add_brain_profile`] | `POST /brain/profiles` |
//! | [`BrainRepository::delete_brain_profile`] | `DELETE /brain/profiles/:id` |
//! | [`BrainRepository::add_mcp_server`] | `POST /brain/mcp/servers` |
//! | [`BrainRepository::toggle_mcp_server_approval`] | `PATCH /brain/mcp/servers/:id/approval` |
//! | [`BrainRepository::delete_mcp_server`] | `DELETE /brain/mcp/servers/:id` |
//! | [`BrainRepository::update_mcp_server_discovery`] | `POST /brain/mcp/servers/:id/discover` |
//! | [`BrainRepository::record_mcp_tool_log`] | `POST /brain/mcp/servers/:id/invoke` |
//! | [`BrainRepository::list_mcp_tool_logs`] | `POST /brain/mcp/servers/:id/invoke` |
//! | [`BrainRepository::list_lane_jobs`] | `GET /brain/lanes` |
//! | [`BrainRepository::database_health`] | `POST /brain/mcp/servers/:id/invoke` (`workspace.health_report`) |
//! | [`BrainRepository::create_sqlite_backup`] | `POST /brain/mcp/servers/:id/invoke` (`workspace.snapshot_backup`) |
//!
//! O restante do domínio depende do worker Python, do runtime MCP, do
//! agendador/canais em memória, de ZIP/binário, do sandbox do SO ou do cofre e
//! permanece no Node (ver a tabela completa em `routes/brain.rs`).
//!
//! ## Escrita
//!
//! O runtime só abre conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa CÓPIA de banco com `test-writable`. Toda
//! mutação roda em `BEGIN IMMEDIATE` (ADR-008).

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{Map, Value};

use crate::workflows::{js_slice, js_string};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// `appendAuditLog` do store (`server/brain/sqliteBrainStore.ts:362-366`).
const INSERT_AUDIT_LOG_SQL: &str = "INSERT INTO audit_logs \
     (id, action, actor, resource, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)";

const LIST_PROFILES_SQL: &str =
    "SELECT * FROM brain_profiles ORDER BY is_local_current DESC, created_at ASC";
const LIST_MCP_SERVERS_SQL: &str =
    "SELECT * FROM mcp_servers ORDER BY is_builtin DESC, created_at ASC";
const LIST_MCP_LOGS_SQL: &str =
    "SELECT * FROM mcp_tool_logs ORDER BY created_at DESC LIMIT ?1";
const LIST_LANE_JOBS_SQL: &str =
    "SELECT * FROM session_lane_jobs ORDER BY created_at DESC LIMIT ?1";

/// Erro de regra de negócio (mensagem do Express) ou falha de SQLite.
#[derive(Debug)]
pub enum BrainError {
    /// Mensagem literal lançada pelo repositório do Node (`throw new Error`).
    Message(String),
    Storage(StorageError),
}

impl From<StorageError> for BrainError {
    fn from(value: StorageError) -> Self {
        Self::Storage(value)
    }
}

impl From<rusqlite::Error> for BrainError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Storage(StorageError::Rusqlite(value))
    }
}

/// Repositório do domínio `brain` sobre uma conexão SQLite.
#[derive(Debug)]
pub struct BrainRepository {
    conn: Connection,
}

impl BrainRepository {
    /// Abre em modo READ-ONLY (leituras migradas).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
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

    /// Hex aleatório do próprio SQLite (`crypto.randomBytes(n)` do Node).
    pub fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    // ==================== LEITURAS ====================

    /// `store.listBrainProfiles()`: `{activeProfileId, profiles}`.
    pub fn list_brain_profiles(&self) -> Result<Value, StorageError> {
        let mut stmt = self.conn.prepare(LIST_PROFILES_SQL)?;
        let mut rows = stmt.query([])?;
        let mut entries: Vec<(Value, bool)> = Vec::new();
        while let Some(row) = rows.next()? {
            let is_active = row.get::<_, i64>("is_active")? == 1;
            entries.push((row_to_connection_profile(row)?, is_active));
        }
        Ok(profiles_envelope(&entries))
    }

    /// `{servers: store.listMcpServers(), logs: store.listMcpToolLogs(25)}`.
    pub fn list_mcp_servers(&self) -> Result<Value, StorageError> {
        let mut out = Map::new();
        out.insert("servers".to_owned(), Value::Array(self.mcp_servers()?));
        out.insert("logs".to_owned(), Value::Array(self.list_mcp_tool_logs(25)?));
        Ok(Value::Object(out))
    }

    // ==================== ESCRITAS ====================

    /// `PATCH /brain/identity`: atualiza `brain_identity` e audita.
    pub fn update_identity(&self, patch: &Value) -> Result<Value, BrainError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let current = self
            .identity_row()?
            .ok_or_else(|| BrainError::Message("Identidade do Cérebro não encontrada.".to_owned()))?;

        let next_name = match patch.get("name") {
            Some(value) => {
                let trimmed = js_defined_string(value);
                let trimmed = trimmed.trim();
                if trimmed.is_empty() {
                    current.name.clone()
                } else {
                    js_slice(trimmed, 64)
                }
            }
            None => current.name.clone(),
        };
        let next_assistant = match patch.get("assistant_name") {
            Some(value) => {
                let trimmed = js_defined_string(value);
                let trimmed = trimmed.trim();
                if trimmed.is_empty() {
                    current.assistant_name.clone()
                } else {
                    js_slice(trimmed, 32)
                }
            }
            None => current.assistant_name.clone(),
        };

        let now = self.now_iso()?;
        self.conn.execute(
            "UPDATE brain_identity SET name = ?1, assistant_name = ?2, updated_at = ?3 WHERE id = ?4",
            params![next_name, next_assistant, now, current.id],
        )?;
        self.append_audit_log(
            "brain.identity.updated",
            "admin",
            &current.id,
            &format!("Nome=\"{next_name}\", Assistente=\"{next_assistant}\""),
            &now,
        )?;
        let identity = self.identity_value()?.unwrap_or(Value::Null);
        tx.commit()?;
        Ok(identity)
    }

    /// `POST /brain/profiles`: valida, insere `brain_profiles` e audita.
    /// Devolve `{created, activeProfileId, profiles}`.
    pub fn add_brain_profile(&self, input: &Value) -> Result<Value, BrainError> {
        let name = js_slice(string_or(input.get("name"), "").trim(), 64);
        if name.encode_utf16().count() < 2 {
            return Err(BrainError::Message(
                "Informe um nome amigável para este Cérebro (mínimo 2 caracteres).".to_owned(),
            ));
        }
        let normalized_url = validate_brain_profile_url(&string_or(input.get("baseUrl"), ""))
            .map_err(BrainError::Message)?;

        let mode = match input.get("mode").and_then(Value::as_str) {
            Some("local_sqlite") => "local_sqlite",
            Some("cloud") => "cloud",
            _ => "docker_postgres",
        };
        let database_engine = match mode {
            "local_sqlite" => "SQLite WAL + sqlite-vec",
            "cloud" => "PostgreSQL 16 + HTTPS",
            _ => "PostgreSQL 16 + pgvector + Redis",
        };
        let description = {
            let raw = js_slice(string_or(input.get("description"), "").trim(), 220);
            if raw.is_empty() {
                match mode {
                    "local_sqlite" => {
                        "Instância local sem Docker rodando diretamente na máquina.".to_owned()
                    }
                    "cloud" => "Instância remota protegida por HTTPS.".to_owned(),
                    _ => "Contêiner Docker Compose com PostgreSQL + pgvector e Redis.".to_owned(),
                }
            } else {
                raw
            }
        };
        let capabilities = match mode {
            "local_sqlite" => vec!["sqlite-wal", "gemini-cloud"],
            _ => vec!["postgres-pgvector", "redis-queue", "ollama-local"],
        };

        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let id = format!(
            "brain_{}_{}",
            base36(now_ms()),
            self.random_hex(2)?
        );
        self.conn.execute(
            "INSERT INTO brain_profiles
              (id, name, base_url, mode, database_engine, description, is_default, is_local_current, is_active,
               status, latency_ms, last_checked_at, capabilities_json, version, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, 0, 'offline', NULL, NULL, ?7, '3.8.0', ?8, ?8)",
            params![
                id,
                name,
                normalized_url,
                mode,
                database_engine,
                description,
                serde_json::to_string(&capabilities).expect("capabilities é JSON"),
                now
            ],
        )?;
        self.append_audit_log(
            "brain.profile.created",
            "admin",
            &id,
            &format!("{name} ({mode}) -> {normalized_url}"),
            &now,
        )?;
        let listed = self.list_brain_profiles()?;
        tx.commit()?;
        let mut out = Map::new();
        out.insert("created".to_owned(), find_by_id(&listed, "profiles", &id));
        merge_payload(&mut out, listed);
        Ok(Value::Object(out))
    }

    /// `DELETE /brain/profiles/:id`: remove e audita; o local padrão é protegido.
    pub fn delete_brain_profile(&self, id: &str) -> Result<Value, BrainError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let existing = self
            .conn
            .query_row(
                "SELECT id, name, is_local_current, is_active FROM brain_profiles WHERE id = ?1",
                [id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| BrainError::Message("Cérebro não encontrado.".to_owned()))?;
        if existing.2 == 1 {
            return Err(BrainError::Message(
                "O Cérebro local padrão desta máquina não pode ser removido.".to_owned(),
            ));
        }
        self.conn
            .execute("DELETE FROM brain_profiles WHERE id = ?1", [id])?;
        if existing.3 == 1 {
            self.conn.execute(
                "UPDATE brain_profiles SET is_active = 1 WHERE is_local_current = 1",
                [],
            )?;
        }
        let now = self.now_iso()?;
        self.append_audit_log(
            "brain.profile.deleted",
            "admin",
            id,
            &format!("Cérebro \"{}\" removido", existing.1),
            &now,
        )?;
        let listed = self.list_brain_profiles()?;
        tx.commit()?;
        Ok(listed)
    }

    /// `POST /brain/mcp/servers`: valida, insere `mcp_servers` e audita.
    pub fn add_mcp_server(&self, input: &Value) -> Result<Value, BrainError> {
        let name = js_slice(string_or(input.get("name"), "").trim(), 64);
        if name.encode_utf16().count() < 2 {
            return Err(BrainError::Message(
                "Informe um nome para o servidor MCP (mínimo 2 caracteres).".to_owned(),
            ));
        }
        let transport = if input.get("transport").and_then(Value::as_str) == Some("http") {
            "http"
        } else {
            "stdio"
        };
        let mut endpoint = js_slice(string_or(input.get("endpoint"), "").trim(), 240);
        if endpoint.is_empty() {
            return Err(BrainError::Message(
                "Informe o endpoint ou comando de identificação do servidor MCP.".to_owned(),
            ));
        }
        if transport == "http" {
            endpoint = validate_brain_profile_url(&endpoint).map_err(BrainError::Message)?;
        } else if endpoint
            .chars()
            .any(|c| matches!(c, ';' | '&' | '|' | '`' | '$' | '<' | '>'))
        {
            return Err(BrainError::Message(
                "Identificador stdio não pode conter operadores de shell.".to_owned(),
            ));
        }
        let description = {
            let raw = js_slice(string_or(input.get("description"), "").trim(), 240);
            if raw.is_empty() {
                format!(
                    "Servidor MCP ({}) aguardando aprovação e descoberta de ferramentas.",
                    transport.to_ascii_uppercase()
                )
            } else {
                raw
            }
        };

        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let id = format!("mcp_{}_{}", base36(now_ms()), self.random_hex(2)?);
        self.conn.execute(
            "INSERT INTO mcp_servers
              (id, name, transport, endpoint, description, is_approved, is_builtin, status, tools_json, last_checked_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, 0, 'standby', '[]', NULL, ?6, ?6)",
            params![id, name, transport, endpoint, description, now],
        )?;
        self.append_audit_log(
            "brain.mcp.registered",
            "admin",
            &id,
            &format!("{name} ({transport}) -> {endpoint}"),
            &now,
        )?;
        let created = self
            .mcp_server_by_id(&id)?
            .ok_or_else(|| BrainError::Message("Servidor MCP não encontrado.".to_owned()))?;
        tx.commit()?;
        Ok(created)
    }

    /// `PATCH /brain/mcp/servers/:id/approval`: alterna a aprovação e audita.
    pub fn toggle_mcp_server_approval(
        &self,
        id: &str,
        is_approved: bool,
    ) -> Result<Value, BrainError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let existing = self
            .mcp_server_by_id(id)?
            .ok_or_else(|| BrainError::Message("Servidor MCP não encontrado.".to_owned()))?;
        let now = self.now_iso()?;
        self.conn.execute(
            "UPDATE mcp_servers SET is_approved = ?1, updated_at = ?2 WHERE id = ?3",
            params![if is_approved { 1 } else { 0 }, now, id],
        )?;
        let name = existing
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        self.append_audit_log(
            if is_approved {
                "brain.mcp.approved"
            } else {
                "brain.mcp.revoked"
            },
            "admin",
            id,
            &format!(
                "Servidor MCP \"{name}\" {}",
                if is_approved { "aprovado" } else { "bloqueado" }
            ),
            &now,
        )?;
        let updated = self
            .mcp_server_by_id(id)?
            .ok_or_else(|| BrainError::Message("Servidor MCP não encontrado.".to_owned()))?;
        tx.commit()?;
        Ok(updated)
    }

    /// `DELETE /brain/mcp/servers/:id`: remove (nativos protegidos) e audita.
    pub fn delete_mcp_server(&self, id: &str) -> Result<(), BrainError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let existing = self
            .conn
            .query_row(
                "SELECT id, name, is_builtin FROM mcp_servers WHERE id = ?1",
                [id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| BrainError::Message("Servidor MCP não encontrado.".to_owned()))?;
        if existing.2 == 1 {
            return Err(BrainError::Message(
                "Servidores MCP nativos do sistema não podem ser removidos.".to_owned(),
            ));
        }
        self.conn
            .execute("DELETE FROM mcp_servers WHERE id = ?1", [id])?;
        let now = self.now_iso()?;
        self.append_audit_log(
            "brain.mcp.deleted",
            "admin",
            id,
            &format!("Servidor MCP \"{}\" removido", existing.1),
            &now,
        )?;
        tx.commit()?;
        Ok(())
    }

    // ==================== MCP: DESCOBERTA E LOGS ====================

    /// `updateMcpServerDiscovery(id, status, tools)` do store do Node.
    ///
    /// Atualiza `status`, `tools_json`, `last_checked_at` e `updated_at`,
    /// devolvendo o servidor relido. Sem auditoria (o Node também não audita).
    pub fn update_mcp_server_discovery(
        &self,
        id: &str,
        status: &str,
        tools: &Value,
    ) -> Result<Value, BrainError> {
        self.mcp_server_by_id(id)?
            .ok_or_else(|| BrainError::Message("Servidor MCP não encontrado.".to_owned()))?;
        let now = self.now_iso()?;
        self.conn.execute(
            "UPDATE mcp_servers SET status = ?1, tools_json = ?2, last_checked_at = ?3, updated_at = ?3 WHERE id = ?4",
            params![status, tools.to_string(), now, id],
        )?;
        self.mcp_server_by_id(id)?
            .ok_or_else(|| BrainError::Message("Servidor MCP não encontrado.".to_owned()))
    }

    /// `recordMcpToolLog(entry)` do store do Node: grava e devolve o log.
    ///
    /// O `output_summary` persistido é cortado em 600 unidades, mas o objeto
    /// devolvido mantém o valor original (como `{ id, ...entry, created_at }`).
    pub fn record_mcp_tool_log(&self, entry: &Value) -> Result<Value, BrainError> {
        let created_at = self.now_iso()?;
        let id = format!("mcplog_{}_{}", base36(now_ms()), self.random_hex(2)?);
        let server_id = string_or(entry.get("server_id"), "");
        let server_name = string_or(entry.get("server_name"), "");
        let tool_name = string_or(entry.get("tool_name"), "");
        let arguments_json = string_or(entry.get("arguments_json"), "{}");
        let status = string_or(entry.get("status"), "success");
        let output_summary = string_or(entry.get("output_summary"), "");
        let duration_ms = entry
            .get("duration_ms")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
            .unwrap_or(0.0)
            .max(0.0) as i64;
        let actor = string_or(entry.get("actor"), "");
        let actor = if actor.is_empty() {
            "admin".to_owned()
        } else {
            actor
        };

        self.conn.execute(
            "INSERT INTO mcp_tool_logs
              (id, server_id, server_name, tool_name, arguments_json, status, output_summary, duration_ms, actor, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                server_id,
                server_name,
                tool_name,
                arguments_json,
                status,
                js_slice(&output_summary, 600),
                duration_ms,
                actor,
                created_at
            ],
        )?;

        let mut out = Map::new();
        out.insert("id".to_owned(), Value::String(id));
        if let Some(map) = entry.as_object() {
            for (key, value) in map {
                out.insert(key.clone(), value.clone());
            }
        }
        out.insert("created_at".to_owned(), Value::String(created_at));
        Ok(Value::Object(out))
    }

    /// `listMcpToolLogs(limit)` do store do Node (default 25, faixa 1..100).
    pub fn list_mcp_tool_logs(&self, limit: i64) -> Result<Vec<Value>, StorageError> {
        let raw = if limit == 0 { 25 } else { limit };
        let safe_limit = raw.clamp(1, 100);
        let mut stmt = self.conn.prepare(LIST_MCP_LOGS_SQL)?;
        let rows = stmt.query_map([safe_limit], row_to_mcp_log)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// `listLaneJobs(limit)` do store do Node: `Math.min(100, Math.max(1,
    /// Number(limit) || 25))` sobre `session_lane_jobs`, mais recentes primeiro.
    pub fn list_lane_jobs(&self, limit: i64) -> Result<Vec<Value>, StorageError> {
        let raw = if limit == 0 { 25 } else { limit };
        let safe_limit = raw.clamp(1, 100);
        let mut stmt = self.conn.prepare(LIST_LANE_JOBS_SQL)?;
        let rows = stmt.query_map([safe_limit], row_to_lane_job)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// `getDatabaseHealth()` do store do Node: journal mode, `quick_check(1)`,
    /// tamanho do arquivo principal e integridade.
    pub fn database_health(&self) -> Result<Value, StorageError> {
        let journal_mode: String =
            self.conn
                .pragma_query_value(None, "journal_mode", |row| row.get(0))?;
        let integrity: String = self
            .conn
            .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
        let db_path: String = self.conn.query_row(
            "SELECT file FROM pragma_database_list WHERE name = 'main'",
            [],
            |row| row.get(0),
        )?;
        let db_size_bytes = std::fs::metadata(&db_path)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        Ok(serde_json::json!({
            "ok": integrity.to_lowercase() == "ok",
            "journalMode": journal_mode.to_lowercase(),
            "dbSizeBytes": db_size_bytes,
            "integrity": integrity,
        }))
    }

    /// `createSqliteBackupAsync()` do store do Node: `VACUUM INTO` em
    /// `{dataDir}/backups/brain-backup-{stamp}.db`, auditoria e registro.
    pub fn create_sqlite_backup(&self) -> Result<Value, BrainError> {
        let created_at = self.now_iso()?;
        let stamp = created_at.replace(':', "-").replace('.', "-");
        let filename = format!("brain-backup-{stamp}.db");
        let db_path: String = self.conn.query_row(
            "SELECT file FROM pragma_database_list WHERE name = 'main'",
            [],
            |row| row.get(0),
        )?;
        let backups_dir = Path::new(&db_path)
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("backups");
        std::fs::create_dir_all(&backups_dir).map_err(|source| StorageError::Io {
            path: backups_dir.clone(),
            source,
        })?;
        let target = backups_dir.join(&filename);
        let literal = target.to_string_lossy().replace('\'', "''");
        self.conn.execute_batch(&format!("VACUUM INTO '{literal}'"))?;
        let size_bytes = std::fs::metadata(&target)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        self.append_audit_log(
            "brain.sqlite.backup",
            "admin",
            &filename,
            &format!("Snapshot SQLite assíncrono gerado ({size_bytes} bytes)"),
            &created_at,
        )?;
        Ok(serde_json::json!({
            "filename": filename,
            "path": target.to_string_lossy(),
            "size_bytes": size_bytes,
            "created_at": created_at,
        }))
    }

    // ==================== INTERNOS ====================

    fn mcp_servers(&self) -> Result<Vec<Value>, StorageError> {
        let mut stmt = self.conn.prepare(LIST_MCP_SERVERS_SQL)?;
        let rows = stmt.query_map([], row_to_mcp_server)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn mcp_server_by_id(&self, id: &str) -> Result<Option<Value>, StorageError> {
        let mut stmt = self.conn.prepare("SELECT * FROM mcp_servers WHERE id = ?1")?;
        let mut rows = stmt.query([id])?;
        match rows.next()? {
            Some(row) => Ok(Some(row_to_mcp_server(row)?)),
            None => Ok(None),
        }
    }

    fn identity_row(&self) -> Result<Option<IdentityRow>, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT * FROM brain_identity LIMIT 1", [], |row| {
                Ok(IdentityRow {
                    id: row.get("id")?,
                    name: row.get("name")?,
                    assistant_name: row.get("assistant_name")?,
                })
            })
            .optional()?)
    }

    fn identity_value(&self) -> Result<Option<Value>, StorageError> {
        let mut stmt = self.conn.prepare("SELECT * FROM brain_identity LIMIT 1")?;
        let mut rows = stmt.query([])?;
        match rows.next()? {
            Some(row) => Ok(Some(row_to_identity(row)?)),
            None => Ok(None),
        }
    }

    fn append_audit_log(
        &self,
        action: &str,
        actor: &str,
        resource: &str,
        detail: &str,
        now: &str,
    ) -> Result<(), StorageError> {
        let id = format!("aud_{}_{}", base36(now_ms()), self.random_hex(8)?);
        let actor = if actor.is_empty() { "system" } else { actor };
        self.conn.execute(
            INSERT_AUDIT_LOG_SQL,
            params![id, action, actor, resource, detail, now],
        )?;
        Ok(())
    }
}

struct IdentityRow {
    id: String,
    name: String,
    assistant_name: String,
}

/// `rowToConnectionProfile` (`brainProfilesRepo.ts`), mesma ordem de chaves.
fn row_to_connection_profile(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(row.get("id")?));
    out.insert("name".to_owned(), Value::String(row.get("name")?));
    out.insert("baseUrl".to_owned(), Value::String(row.get("base_url")?));
    out.insert("mode".to_owned(), Value::String(row.get("mode")?));
    out.insert(
        "databaseEngine".to_owned(),
        Value::String(row.get("database_engine")?),
    );
    out.insert(
        "description".to_owned(),
        Value::String(row.get("description")?),
    );
    out.insert(
        "isDefault".to_owned(),
        Value::Bool(row.get::<_, i64>("is_default")? != 0),
    );
    out.insert(
        "isLocalCurrent".to_owned(),
        Value::Bool(row.get::<_, i64>("is_local_current")? != 0),
    );
    out.insert("status".to_owned(), Value::String(row.get("status")?));
    out.insert(
        "latencyMs".to_owned(),
        match row.get::<_, Option<i64>>("latency_ms")? {
            Some(value) => Value::from(value),
            None => Value::Null,
        },
    );
    out.insert(
        "lastCheckedAt".to_owned(),
        match row.get::<_, Option<String>>("last_checked_at")? {
            Some(value) => Value::String(value),
            None => Value::Null,
        },
    );
    out.insert(
        "capabilities".to_owned(),
        parse_json_or_array(row.get("capabilities_json")?),
    );
    out.insert("version".to_owned(), Value::String(row.get("version")?));
    Ok(Value::Object(out))
}

/// `rowToMcpServer` (`workspaceMcpRepo.ts`), mesma ordem de chaves.
fn row_to_mcp_server(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(row.get("id")?));
    out.insert("name".to_owned(), Value::String(row.get("name")?));
    out.insert(
        "transport".to_owned(),
        Value::String(
            match row.get::<_, String>("transport")?.as_str() {
                "http" => "http",
                _ => "stdio",
            }
            .to_owned(),
        ),
    );
    out.insert("endpoint".to_owned(), Value::String(row.get("endpoint")?));
    out.insert(
        "description".to_owned(),
        Value::String(row.get("description")?),
    );
    out.insert(
        "is_approved".to_owned(),
        Value::Bool(row.get::<_, i64>("is_approved")? != 0),
    );
    out.insert(
        "is_builtin".to_owned(),
        Value::Bool(row.get::<_, i64>("is_builtin")? != 0),
    );
    out.insert(
        "status".to_owned(),
        Value::String(
            match row.get::<_, String>("status")?.as_str() {
                "online" => "online",
                "error" => "error",
                _ => "standby",
            }
            .to_owned(),
        ),
    );
    out.insert("tools".to_owned(), parse_json_or_array(row.get("tools_json")?));
    out.insert(
        "last_checked_at".to_owned(),
        match row.get::<_, Option<String>>("last_checked_at")? {
            Some(value) if !value.is_empty() => Value::String(value),
            _ => Value::Null,
        },
    );
    out.insert("created_at".to_owned(), Value::String(row.get("created_at")?));
    out.insert("updated_at".to_owned(), Value::String(row.get("updated_at")?));
    Ok(Value::Object(out))
}

/// Linha crua de `mcp_tool_logs` (`SELECT *`), na ordem das colunas da tabela.
fn row_to_mcp_log(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(row.get("id")?));
    out.insert("server_id".to_owned(), Value::String(row.get("server_id")?));
    out.insert(
        "server_name".to_owned(),
        Value::String(row.get("server_name")?),
    );
    out.insert("tool_name".to_owned(), Value::String(row.get("tool_name")?));
    out.insert(
        "arguments_json".to_owned(),
        Value::String(row.get("arguments_json")?),
    );
    out.insert("status".to_owned(), Value::String(row.get("status")?));
    out.insert(
        "output_summary".to_owned(),
        Value::String(row.get("output_summary")?),
    );
    out.insert(
        "duration_ms".to_owned(),
        Value::from(row.get::<_, i64>("duration_ms")?),
    );
    out.insert("actor".to_owned(), Value::String(row.get("actor")?));
    out.insert(
        "created_at".to_owned(),
        Value::String(row.get("created_at")?),
    );
    Ok(Value::Object(out))
}

/// Linha crua de `session_lane_jobs` (`SELECT *`), na ordem das colunas da tabela.
fn row_to_lane_job(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(row.get("id")?));
    out.insert("session_id".to_owned(), Value::String(row.get("session_id")?));
    out.insert(
        "workspace_slug".to_owned(),
        Value::String(row.get("workspace_slug")?),
    );
    out.insert("job_type".to_owned(), Value::String(row.get("job_type")?));
    out.insert("status".to_owned(), Value::String(row.get("status")?));
    out.insert(
        "duration_ms".to_owned(),
        Value::from(row.get::<_, i64>("duration_ms")?),
    );
    out.insert("summary".to_owned(), Value::String(row.get("summary")?));
    out.insert(
        "error_message".to_owned(),
        match row.get::<_, Option<String>>("error_message")? {
            Some(value) => Value::String(value),
            None => Value::Null,
        },
    );
    out.insert(
        "created_at".to_owned(),
        Value::String(row.get("created_at")?),
    );
    out.insert(
        "finished_at".to_owned(),
        match row.get::<_, Option<String>>("finished_at")? {
            Some(value) => Value::String(value),
            None => Value::Null,
        },
    );
    Ok(Value::Object(out))
}

/// `getIdentity()` cru (`SELECT *`), na ordem das colunas de `brain_identity`.
fn row_to_identity(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(row.get("id")?));
    out.insert("name".to_owned(), Value::String(row.get("name")?));
    out.insert("mode".to_owned(), Value::String(row.get("mode")?));
    out.insert(
        "schema_version".to_owned(),
        Value::String(row.get("schema_version")?),
    );
    out.insert(
        "database_engine".to_owned(),
        Value::String(row.get("database_engine")?),
    );
    out.insert(
        "assistant_name".to_owned(),
        Value::String(row.get("assistant_name")?),
    );
    out.insert(
        "mdns_service".to_owned(),
        Value::String(row.get("mdns_service")?),
    );
    out.insert(
        "created_at".to_owned(),
        Value::String(row.get("created_at")?),
    );
    out.insert(
        "updated_at".to_owned(),
        Value::String(row.get("updated_at")?),
    );
    Ok(Value::Object(out))
}

fn profiles_envelope(entries: &[(Value, bool)]) -> Value {
    let active = entries
        .iter()
        .find(|(_, is_active)| *is_active)
        .map(|(profile, _)| profile)
        .or_else(|| entries.first().map(|(profile, _)| profile));
    let active_id = active
        .and_then(|profile| profile.get("id"))
        .cloned()
        .unwrap_or_else(|| Value::String("brain_local_primary".to_owned()));
    let mut out = Map::new();
    out.insert("activeProfileId".to_owned(), active_id);
    out.insert(
        "profiles".to_owned(),
        Value::Array(entries.iter().map(|(profile, _)| profile.clone()).collect()),
    );
    Value::Object(out)
}

fn find_by_id(envelope: &Value, key: &str, id: &str) -> Value {
    envelope
        .get(key)
        .and_then(Value::as_array)
        .and_then(|items| {
            items.iter().find(|item| {
                item.get("id").and_then(Value::as_str) == Some(id)
            })
        })
        .cloned()
        .unwrap_or(Value::Null)
}

fn merge_payload(target: &mut Map<String, Value>, payload: Value) {
    if let Value::Object(payload) = payload {
        for (key, value) in payload {
            target.insert(key, value);
        }
    }
}

/// `safeJsonParse<T>(raw, [])`.
fn parse_json_or_array(raw: String) -> Value {
    serde_json::from_str(&raw).unwrap_or_else(|_| Value::Array(Vec::new()))
}

/// `String(value || fallback)` (o mesmo de `packs.rs`).
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if crate::workflows::js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// `String(value)` para um campo definido (inclui `null` → `"null"`).
fn js_defined_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        other => js_string(other),
    }
}

// ==================== URL DO CÉREBRO ====================

/// Porte de `validateBrainProfileUrl` (`brainArchitectureEngine.ts`).
/// Devolve a URL normalizada ou a mensagem de erro literal.
pub fn validate_brain_profile_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Informe o endereço do servidor do Cérebro.".to_owned());
    }
    let parsed = match url::Url::parse(trimmed) {
        Ok(parsed) => parsed,
        Err(_) => {
            return Err(
                "Endereço inválido. Use algo como http://localhost:3000 ou https://meu-cerebro.ts.net"
                    .to_owned(),
            )
        }
    };
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Use apenas conexões http:// (rede local) ou https:// (remoto).".to_owned());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Não inclua usuário ou senha no endereço do servidor.".to_owned());
    }
    let hostname = parsed.host_str().unwrap_or("").to_lowercase();
    if is_blocked_metadata_host(&hostname) {
        return Err(
            "Este endereço reservado não é permitido como servidor de Cérebro.".to_owned(),
        );
    }
    let local_lan = is_private_lan_or_local_host(&hostname);
    if parsed.scheme() == "http" && !local_lan {
        return Err(
            "Servidores externos precisam usar HTTPS seguro (https://). HTTP é liberado apenas na sua rede local."
                .to_owned(),
        );
    }
    let clean_path = parsed.path().trim_end_matches('/');
    let host = match parsed.port() {
        Some(port) => format!("{}:{port}", parsed.host_str().unwrap_or("")),
        None => parsed.host_str().unwrap_or("").to_owned(),
    };
    Ok(format!("{}://{host}{clean_path}", parsed.scheme()))
}

fn is_private_lan_or_local_host(hostname: &str) -> bool {
    let host = hostname.to_lowercase();
    if host == "localhost" || host == "127.0.0.1" || host.ends_with(".local") {
        return true;
    }
    let octets: Vec<Option<u32>> = host
        .split('.')
        .map(|part| {
            if !part.is_empty() && part.len() <= 3 && part.chars().all(|c| c.is_ascii_digit()) {
                part.parse::<u32>().ok()
            } else {
                None
            }
        })
        .collect();
    if octets.len() != 4 || octets.iter().any(Option::is_none) {
        return false;
    }
    let a = octets[0].unwrap();
    let b = octets[1].unwrap();
    if a == 192 && b == 168 {
        return true;
    }
    if a == 10 {
        return true;
    }
    if a == 172 && (16..=31).contains(&b) {
        return true;
    }
    if a == 100 && (64..=127).contains(&b) {
        return true;
    }
    false
}

fn is_blocked_metadata_host(hostname: &str) -> bool {
    let host = hostname
        .to_lowercase()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_owned();
    host == "169.254.169.254"
        || host.starts_with("169.254.")
        || host == "metadata.google.internal"
        || host == "metadata.goog"
        || host == "0.0.0.0"
        || host == "::"
        || host.starts_with("fe80:")
}

// ==================== HELPERS JS ====================

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}

/// `Date.now().toString(36)`.
fn base36(mut value: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).expect("base36 é ASCII")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DDL: &str = "
        CREATE TABLE brain_identity (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'local_sqlite',
          schema_version TEXT NOT NULL DEFAULT '2.3.0',
          database_engine TEXT NOT NULL DEFAULT 'SQLite WAL + FTS5 + Vetores',
          assistant_name TEXT NOT NULL DEFAULT 'calmon',
          mdns_service TEXT NOT NULL DEFAULT '_calmon-brain._tcp.local',
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE brain_profiles (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'local_sqlite', database_engine TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '', is_default INTEGER NOT NULL DEFAULT 0,
          is_local_current INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'offline', latency_ms INTEGER, last_checked_at TEXT,
          capabilities_json TEXT NOT NULL DEFAULT '[]', version TEXT NOT NULL DEFAULT '3.9.0',
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE mcp_servers (
          id TEXT PRIMARY KEY, name TEXT NOT NULL,
          transport TEXT NOT NULL CHECK(transport IN ('stdio', 'http')),
          endpoint TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
          is_approved INTEGER NOT NULL DEFAULT 0, is_builtin INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'standby', tools_json TEXT NOT NULL DEFAULT '[]',
          last_checked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE mcp_tool_logs (
          id TEXT PRIMARY KEY,
          server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
          server_name TEXT NOT NULL, tool_name TEXT NOT NULL,
          arguments_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'success',
          output_summary TEXT NOT NULL DEFAULT '', duration_ms INTEGER NOT NULL DEFAULT 0,
          actor TEXT NOT NULL DEFAULT 'admin', created_at TEXT NOT NULL
        );
        CREATE TABLE audit_logs (
          id TEXT PRIMARY KEY, action TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'system',
          resource TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
        );
        CREATE TABLE session_lane_jobs (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
          workspace_slug TEXT NOT NULL DEFAULT 'default', job_type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'completed', duration_ms INTEGER NOT NULL DEFAULT 0,
          summary TEXT NOT NULL DEFAULT '', error_message TEXT,
          created_at TEXT NOT NULL, finished_at TEXT
        );
    ";

    fn seeded() -> (tempfile::TempDir, BrainRepository) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = BrainRepository::writable(&path).unwrap();
        repo.connection().execute_batch(DDL).unwrap();
        repo.connection()
            .execute_batch(
                "INSERT INTO brain_identity (id, name, assistant_name, created_at, updated_at)
                 VALUES ('brain_local', 'Cérebro Local', 'calmon', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
                 INSERT INTO brain_profiles (id, name, base_url, database_engine, is_local_current, is_active, created_at, updated_at)
                 VALUES ('brain_local_primary', 'Local', 'http://localhost:3000', 'SQLite', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
                 INSERT INTO mcp_servers (id, name, transport, endpoint, is_builtin, created_at, updated_at)
                 VALUES ('mcp_builtin', 'MCP Nativo', 'stdio', 'builtin://memory', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');",
            )
            .unwrap();
        (dir, repo)
    }

    #[test]
    fn perfis_listam_com_ativo_e_crud_audita() {
        let (_dir, repo) = seeded();
        let listed = repo.list_brain_profiles().unwrap();
        assert_eq!(listed["activeProfileId"], "brain_local_primary");
        assert_eq!(listed["profiles"].as_array().unwrap().len(), 1);

        let created = repo
            .add_brain_profile(&json!({
                "name": "  Remoto  ",
                "baseUrl": "http://localhost:4444/",
                "mode": "local_sqlite"
            }))
            .unwrap();
        assert_eq!(created["created"]["name"], "Remoto");
        assert_eq!(created["created"]["baseUrl"], "http://localhost:4444");
        assert_eq!(created["created"]["mode"], "local_sqlite");
        let id = created["created"]["id"].as_str().unwrap().to_owned();

        let deleted = repo.delete_brain_profile(&id).unwrap();
        assert_eq!(deleted["profiles"].as_array().unwrap().len(), 1);

        let missing = repo.delete_brain_profile("brain_nao_existe").unwrap_err();
        assert!(matches!(missing, BrainError::Message(message) if message == "Cérebro não encontrado."));
        let local = repo.delete_brain_profile("brain_local_primary").unwrap_err();
        assert!(matches!(local, BrainError::Message(message) if message.contains("local padrão")));

        let audits: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM audit_logs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(audits, 2);
    }

    #[test]
    fn mcp_registra_aprova_e_remove_com_auditoria() {
        let (_dir, repo) = seeded();
        let created = repo
            .add_mcp_server(&json!({
                "name": "MCP Teste",
                "transport": "http",
                "endpoint": "http://localhost:5555/"
            }))
            .unwrap();
        assert_eq!(created["endpoint"], "http://localhost:5555");
        let id = created["id"].as_str().unwrap().to_owned();

        let approved = repo.toggle_mcp_server_approval(&id, true).unwrap();
        assert_eq!(approved["is_approved"], true);
        repo.delete_mcp_server(&id).unwrap();
        assert_eq!(repo.list_mcp_servers().unwrap()["servers"].as_array().unwrap().len(), 1);

        let builtin = repo.delete_mcp_server("mcp_builtin").unwrap_err();
        assert!(matches!(builtin, BrainError::Message(message) if message.contains("nativos")));
        let missing = repo.toggle_mcp_server_approval("mcp_x", true).unwrap_err();
        assert!(matches!(missing, BrainError::Message(message) if message == "Servidor MCP não encontrado."));
    }

    #[test]
    fn mcp_discovery_logs_health_e_backup() {
        let (_dir, repo) = seeded();
        let tools = json!([{
            "name": "eco",
            "description": "Ecoa",
            "requires_approval": false,
            "input_hint": "{}",
        }]);
        let updated = repo
            .update_mcp_server_discovery("mcp_builtin", "online", &tools)
            .unwrap();
        assert_eq!(updated["status"], "online");
        assert_eq!(updated["tools"][0]["name"], "eco");
        assert!(updated["last_checked_at"].is_string());
        let missing = repo
            .update_mcp_server_discovery("mcp_x", "online", &tools)
            .unwrap_err();
        assert!(matches!(missing, BrainError::Message(message) if message == "Servidor MCP não encontrado."));

        let log = repo
            .record_mcp_tool_log(&json!({
                "server_id": "mcp_builtin",
                "server_name": "MCP Nativo",
                "tool_name": "eco",
                "arguments_json": "{}",
                "status": "success",
                "output_summary": "ok",
                "duration_ms": 3,
                "actor": "admin",
            }))
            .unwrap();
        assert!(log["id"].as_str().unwrap().starts_with("mcplog_"));
        assert!(log["created_at"].is_string());
        let listed = repo.list_mcp_tool_logs(25).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["tool_name"], "eco");
        assert_eq!(repo.list_mcp_servers().unwrap()["logs"].as_array().unwrap().len(), 1);

        let health = repo.database_health().unwrap();
        assert_eq!(health["ok"], true);
        assert_eq!(health["integrity"], "ok");
        assert_eq!(health["journalMode"], "wal");
        assert!(health["dbSizeBytes"].as_u64().unwrap() > 0);

        let backup = repo.create_sqlite_backup().unwrap();
        assert!(backup["filename"].as_str().unwrap().starts_with("brain-backup-"));
        assert!(std::path::Path::new(backup["path"].as_str().unwrap()).exists());
        assert!(backup["size_bytes"].as_u64().unwrap() > 0);
    }

    #[test]
    fn lane_jobs_listam_em_ordem_decrescente_com_faixa() {
        let (_dir, repo) = seeded();
        repo.connection()
            .execute_batch(
                "INSERT INTO session_lane_jobs (id, session_id, job_type, created_at) VALUES
                   ('lane_a', 'sess-1', 'job.a', '2026-01-01T00:00:01.000Z'),
                   ('lane_b', 'sess-1', 'job.b', '2026-01-01T00:00:03.000Z'),
                   ('lane_c', 'sess-2', 'job.c', '2026-01-01T00:00:02.000Z');",
            )
            .unwrap();

        let limited = repo.list_lane_jobs(2).unwrap();
        assert_eq!(limited.len(), 2);
        // `ORDER BY created_at DESC LIMIT 2`.
        assert_eq!(limited[0]["id"], "lane_b");
        assert_eq!(limited[1]["id"], "lane_c");
        assert_eq!(limited[0]["workspace_slug"], "default");
        assert_eq!(limited[0]["status"], "completed");
        assert_eq!(limited[0]["duration_ms"], 0);
        assert_eq!(limited[0]["error_message"], Value::Null);
        assert_eq!(limited[0]["finished_at"], Value::Null);

        // `Number(limit) || 25` e a faixa 1..100.
        assert_eq!(repo.list_lane_jobs(0).unwrap().len(), 3);
        assert_eq!(repo.list_lane_jobs(-5).unwrap().len(), 1);
        assert_eq!(repo.list_lane_jobs(500).unwrap().len(), 3);
    }

    #[test]
    fn validacoes_espelham_o_express() {
        let (_dir, repo) = seeded();
        let short = repo.add_brain_profile(&json!({"name": "x", "baseUrl": "http://localhost:1"})).unwrap_err();
        assert!(matches!(short, BrainError::Message(message) if message.starts_with("Informe um nome amigável")));
        let external = repo.add_brain_profile(&json!({"name": "Remoto", "baseUrl": "http://example.com"})).unwrap_err();
        assert!(matches!(external, BrainError::Message(message) if message.starts_with("Servidores externos")));
        let metadata = repo.add_brain_profile(&json!({"name": "Meta", "baseUrl": "http://169.254.169.254"})).unwrap_err();
        assert!(matches!(metadata, BrainError::Message(message) if message.contains("reservado")));
        let shell = repo.add_mcp_server(&json!({"name": "Shell", "transport": "stdio", "endpoint": "bash; rm"})).unwrap_err();
        assert!(matches!(shell, BrainError::Message(message) if message.contains("operadores de shell")));
    }

    #[test]
    fn identidade_aplica_trim_e_mantem_valor_vazio() {
        let (_dir, repo) = seeded();
        let updated = repo.update_identity(&json!({"name": "  Novo Nome  ", "assistant_name": "  "})).unwrap();
        assert_eq!(updated["name"], "Novo Nome");
        assert_eq!(updated["assistant_name"], "calmon");
    }

    #[test]
    fn validacao_de_url_normaliza_host_e_caminho() {
        assert_eq!(
            validate_brain_profile_url("http://localhost:3000/foo//").unwrap(),
            "http://localhost:3000/foo"
        );
        assert_eq!(
            validate_brain_profile_url("https://meu-cerebro.ts.net/").unwrap(),
            "https://meu-cerebro.ts.net"
        );
        assert!(validate_brain_profile_url("ftp://localhost").is_err());
        assert!(validate_brain_profile_url("http://user:pass@localhost").is_err());
    }
}
