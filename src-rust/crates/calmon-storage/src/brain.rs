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
//! | [`BrainRepository::update_brain_profile_health`] | `POST /brain/profiles/:id/ping` |
//! | [`BrainRepository::delete_brain_profile`] | `DELETE /brain/profiles/:id` |
//! | [`BrainRepository::add_mcp_server`] | `POST /brain/mcp/servers` |
//! | [`BrainRepository::toggle_mcp_server_approval`] | `PATCH /brain/mcp/servers/:id/approval` |
//! | [`BrainRepository::delete_mcp_server`] | `DELETE /brain/mcp/servers/:id` |
//! | [`BrainRepository::update_mcp_server_discovery`] | `POST /brain/mcp/servers/:id/discover` |
//! | [`BrainRepository::record_mcp_tool_log`] | `POST /brain/mcp/servers/:id/invoke` |
//! | [`BrainRepository::list_mcp_tool_logs`] | `POST /brain/mcp/servers/:id/invoke` |
//! | [`BrainRepository::list_lane_jobs`] | `GET /brain/lanes` |
//! | [`BrainRepository::database_health`] | `POST /brain/mcp/servers/:id/invoke` (`workspace.health_report`) |
//! | [`BrainRepository::create_sqlite_backup`] | `POST /brain/mcp/servers/:id/invoke` (`workspace.snapshot_backup`) e `POST /brain/backup` |
//! | [`BrainRepository::list_backups`] | `GET /brain/backups` (e `POST /brain/backup`) |
//! | [`BrainRepository::list_scheduled_jobs`] | `GET /brain/scheduler/jobs` |
//! | [`BrainRepository::upsert_scheduled_job`] | `POST /brain/scheduler/jobs` |
//! | [`BrainRepository::delete_scheduled_job`] | `DELETE /brain/scheduler/jobs/:id` |
//! | [`BrainRepository::list_channel_bindings`] | `GET /brain/channels/bindings` |
//! | [`BrainRepository::upsert_channel_binding`] | `POST /brain/channels/bindings` |
//! | [`BrainRepository::delete_channel_binding`] | `DELETE /brain/channels/bindings/:id` |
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
const LIST_MCP_LOGS_SQL: &str = "SELECT * FROM mcp_tool_logs ORDER BY created_at DESC LIMIT ?1";
const LIST_LANE_JOBS_SQL: &str =
    "SELECT * FROM session_lane_jobs ORDER BY created_at DESC LIMIT ?1";
const LIST_SCHEDULED_JOBS_SQL: &str = "SELECT * FROM scheduled_jobs ORDER BY updated_at DESC";
const LIST_SCHEDULED_JOBS_BY_USER_SQL: &str =
    "SELECT * FROM scheduled_jobs WHERE user_id = ?1 ORDER BY updated_at DESC";
const LIST_CHANNEL_BINDINGS_SQL: &str = "SELECT * FROM channel_bindings ORDER BY updated_at DESC";
const LIST_CHANNEL_BINDINGS_BY_USER_SQL: &str =
    "SELECT * FROM channel_bindings WHERE user_id = ?1 ORDER BY updated_at DESC";
const UPSERT_SCHEDULED_JOB_SQL: &str = "INSERT INTO scheduled_jobs (
        id, user_id, name, cron_expr, target_type, target_ref, payload_json,
        enabled, last_run_at, last_status, next_run_at, created_at, updated_at
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
    ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        cron_expr = excluded.cron_expr,
        target_type = excluded.target_type,
        target_ref = excluded.target_ref,
        payload_json = excluded.payload_json,
        enabled = excluded.enabled,
        next_run_at = excluded.next_run_at,
        updated_at = excluded.updated_at";
const UPSERT_CHANNEL_BINDING_SQL: &str = "INSERT INTO channel_bindings (
        id, user_id, provider, label, external_chat_id, agent_role,
        workspace_slug, webhook_secret_hint, enabled, last_message_at, created_at, updated_at
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
    ON CONFLICT(id) DO UPDATE SET
        label = excluded.label,
        external_chat_id = excluded.external_chat_id,
        agent_role = excluded.agent_role,
        workspace_slug = excluded.workspace_slug,
        webhook_secret_hint = excluded.webhook_secret_hint,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at";
const SAVE_STATE_NAMESPACE_SQL: &str =
    "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
     VALUES (?1, ?2, ?3)
     ON CONFLICT(namespace) DO UPDATE SET
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at";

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

    /// Semeia identidade e perfil local padrão em banco limpo, como o boot do
    /// Node (`brain_identity` + `brain_profiles`). Não sobrescreve dados existentes.
    pub fn ensure_default_identity_and_profile(&self) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let identity_count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM brain_identity", [], |row| row.get(0))?;
        if identity_count == 0 {
            let id = format!("brain_local_{}", self.random_hex(4)?);
            let name = std::env::var("BRAIN_NAME")
                .ok()
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "Esta Máquina · Local (Sem Docker)".to_owned());
            self.conn.execute(
                "INSERT INTO brain_identity
                  (id, name, mode, schema_version, database_engine, assistant_name, mdns_service, created_at, updated_at)
                 VALUES (?1, ?2, 'local_sqlite', '2.3.0', 'SQLite WAL + FTS5 + Vetores', 'calmon', '_calmon-brain._tcp.local', ?3, ?3)",
                params![id, name, now],
            )?;
        }
        let profile_count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM brain_profiles", [], |row| row.get(0))?;
        if profile_count == 0 {
            self.conn.execute(
                "INSERT INTO brain_profiles
                  (id, name, base_url, mode, database_engine, description, is_default, is_local_current, is_active,
                   status, latency_ms, last_checked_at, capabilities_json, version, created_at, updated_at)
                 VALUES ('brain_local_primary', 'Esta Máquina · Local (Sem Docker)', 'http://localhost:3000',
                   'local_sqlite', 'SQLite WAL + sqlite-vec',
                   'Banco local leve em pasta única (~/Calmon-Brain). Ideal para uso direto sem precisar instalar Docker.',
                   1, 1, 1, 'online', NULL, NULL,
                   '[\"sqlite-wal\",\"gemini-cloud\"]', '3.8.0-dual', ?1, ?1)",
                params![now],
            )?;
        }
        tx.commit()?;
        Ok(())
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
        out.insert(
            "logs".to_owned(),
            Value::Array(self.list_mcp_tool_logs(25)?),
        );
        Ok(Value::Object(out))
    }

    // ==================== ESCRITAS ====================

    /// `PATCH /brain/identity`: atualiza `brain_identity` e audita.
    pub fn update_identity(&self, patch: &Value) -> Result<Value, BrainError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let current = self.identity_row()?.ok_or_else(|| {
            BrainError::Message("Identidade do Cérebro não encontrada.".to_owned())
        })?;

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
        let id = format!("brain_{}_{}", base36(now_ms()), self.random_hex(2)?);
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

    /// `updateBrainProfileHealth(id, status, latencyMs, checkedAt)` do
    /// `brainProfilesRepo.ts`: grava a saúde do perfil (`status`, latência e
    /// verificação) e devolve `{profile, profiles}`. Perfil inexistente é a
    /// mensagem literal do Node (a rota decide o status).
    pub fn update_brain_profile_health(
        &self,
        id: &str,
        status: &str,
        latency_ms: Option<i64>,
        checked_at: &str,
    ) -> Result<Value, BrainError> {
        let existing = self
            .conn
            .query_row("SELECT id FROM brain_profiles WHERE id = ?1", [id], |row| {
                row.get::<_, String>(0)
            })
            .optional()?;
        if existing.is_none() {
            return Err(BrainError::Message("Cérebro não encontrado.".to_owned()));
        }
        let now = self.now_iso()?;
        self.conn.execute(
            "UPDATE brain_profiles SET status = ?1, latency_ms = ?2, last_checked_at = ?3, updated_at = ?4 WHERE id = ?5",
            params![status, latency_ms, checked_at, now, id],
        )?;

        let listed = self.list_brain_profiles()?;
        let mut out = Map::new();
        out.insert("profile".to_owned(), find_by_id(&listed, "profiles", id));
        out.insert(
            "profiles".to_owned(),
            listed
                .get("profiles")
                .cloned()
                .unwrap_or_else(|| Value::Array(Vec::new())),
        );
        Ok(Value::Object(out))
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

    // ==================== AGENDADOR & CANAIS ====================

    /// `store.listScheduledJobs(userId?)` do Node: rotinas do dono (ou todas),
    /// mais recentes primeiro (`updated_at DESC`).
    pub fn list_scheduled_jobs(&self, user_id: Option<&str>) -> Result<Value, StorageError> {
        let mut jobs = Vec::new();
        match user_id {
            Some(user_id) => {
                let mut stmt = self.conn.prepare(LIST_SCHEDULED_JOBS_BY_USER_SQL)?;
                let rows = stmt.query_map([user_id], row_to_scheduled_job)?;
                for row in rows {
                    jobs.push(row?);
                }
            }
            None => {
                let mut stmt = self.conn.prepare(LIST_SCHEDULED_JOBS_SQL)?;
                let rows = stmt.query_map([], row_to_scheduled_job)?;
                for row in rows {
                    jobs.push(row?);
                }
            }
        }
        Ok(Value::Array(jobs))
    }

    /// `createOrUpdateJob` do `PersistentSchedulerService` + `upsertScheduledJob`
    /// do store: valida cron/nome/destino (mensagens literais do Node), calcula
    /// `next_run_at` e grava (preservando `last_run_at`/`last_status`/`created_at`).
    pub fn upsert_scheduled_job(&self, input: &Value) -> Result<Value, BrainError> {
        let cron_expr = string_or(input.get("cron_expr"), "");
        if !is_valid_cron_expression(&cron_expr) {
            return Err(BrainError::Message(
                "Expressão cron inválida. Use o formato padrão de 5 campos (ex.: \"*/15 * * * *\" ou \"0 9 * * *\")."
                    .to_owned(),
            ));
        }
        let name = string_or(input.get("name"), "");
        if name.trim().is_empty() {
            return Err(BrainError::Message(
                "Informe um nome para a rotina agendada.".to_owned(),
            ));
        }
        let target_ref = string_or(input.get("target_ref"), "");
        if target_ref.trim().is_empty() {
            return Err(BrainError::Message(
                "Informe o destino (prompt, fluxo ou ferramenta MCP) da rotina.".to_owned(),
            ));
        }

        let now = self.now_iso()?;
        let provided_id = match input.get("id") {
            Some(value) if crate::workflows::js_truthy(value) => Some(js_string(value)),
            _ => None,
        };
        let id = match provided_id {
            Some(id) => js_slice(&id, 80),
            None => js_slice(
                &format!("job_{}_{}", base36(now_ms()), self.random_hex(3)?),
                80,
            ),
        };
        let existing = self
            .conn
            .query_row(
                "SELECT last_run_at, last_status, created_at FROM scheduled_jobs WHERE id = ?1",
                [&id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        let (last_run_at, last_status, created_at) = match existing {
            Some((last_run_at, last_status, created_at)) => (
                last_run_at.filter(|value| !value.is_empty()),
                last_status.filter(|value| !value.is_empty()),
                created_at,
            ),
            None => (None, None, now.clone()),
        };

        let user_id = js_slice(&string_or(input.get("user_id"), "admin"), 80);
        let stored_name = js_slice(&name, 120);
        let stored_cron = js_slice(&cron_expr, 60);
        let target_type = string_or(input.get("target_type"), "agent_prompt");
        let stored_target_ref = js_slice(&target_ref, 240);
        let payload_json = payload_json(input.get("payload"));
        let enabled = enabled_value(input.get("enabled"));
        let next_run_at = self.compute_next_run_iso(&cron_expr)?;
        let updated_at = now;

        self.conn.execute(
            UPSERT_SCHEDULED_JOB_SQL,
            params![
                &id,
                &user_id,
                &stored_name,
                &stored_cron,
                &target_type,
                &stored_target_ref,
                &payload_json,
                if enabled { 1 } else { 0 },
                last_run_at,
                last_status,
                &next_run_at,
                &created_at,
                &updated_at,
            ],
        )?;

        let mut out = Map::new();
        out.insert("id".to_owned(), Value::String(id));
        out.insert("user_id".to_owned(), Value::String(user_id));
        out.insert("name".to_owned(), Value::String(stored_name));
        out.insert("cron_expr".to_owned(), Value::String(stored_cron));
        out.insert("target_type".to_owned(), Value::String(target_type));
        out.insert("target_ref".to_owned(), Value::String(stored_target_ref));
        out.insert("payload_json".to_owned(), Value::String(payload_json));
        out.insert("enabled".to_owned(), Value::Bool(enabled));
        out.insert(
            "last_run_at".to_owned(),
            last_run_at.map(Value::String).unwrap_or(Value::Null),
        );
        out.insert(
            "last_status".to_owned(),
            last_status.map(Value::String).unwrap_or(Value::Null),
        );
        out.insert("next_run_at".to_owned(), Value::String(next_run_at));
        out.insert("created_at".to_owned(), Value::String(created_at));
        out.insert("updated_at".to_owned(), Value::String(updated_at));
        Ok(Value::Object(out))
    }

    /// `deleteJob` do serviço + efeito colateral do Node: ao remover uma rotina
    /// de fluxo, desliga `schedule_enabled` do fluxo salvo em
    /// `app_state_snapshots['saved_workflows']` (o Node parte da memória).
    pub fn delete_scheduled_job(
        &self,
        id: &str,
        user_id: Option<&str>,
    ) -> Result<bool, BrainError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let target = match user_id {
            Some(user_id) => self
                .conn
                .query_row(
                    "SELECT target_type, target_ref FROM scheduled_jobs WHERE id = ?1 AND user_id = ?2",
                    params![id, user_id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?,
            None => self
                .conn
                .query_row(
                    "SELECT target_type, target_ref FROM scheduled_jobs WHERE id = ?1",
                    [id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?,
        };
        let deleted = match user_id {
            Some(user_id) => self.conn.execute(
                "DELETE FROM scheduled_jobs WHERE id = ?1 AND user_id = ?2",
                params![id, user_id],
            )?,
            None => self
                .conn
                .execute("DELETE FROM scheduled_jobs WHERE id = ?1", [id])?,
        } > 0;
        if deleted {
            if let Some((target_type, target_ref)) = target {
                if target_type == "workflow" {
                    self.disable_workflow_schedule(&target_ref)?;
                }
            }
        }
        tx.commit()?;
        Ok(deleted)
    }

    /// Desliga o agendamento do fluxo salvo (equivalente ao `persistStateNamespace`
    /// de `saved_workflows` depois de mutar `serverState.savedWorkflows`).
    fn disable_workflow_schedule(&self, workflow_id: &str) -> Result<(), StorageError> {
        let payload = self
            .conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'saved_workflows'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        let Some(payload) = payload else {
            return Ok(());
        };
        let Ok(Value::Array(mut workflows)) = serde_json::from_str::<Value>(&payload) else {
            return Ok(());
        };
        let now = self.now_iso()?;
        let position = workflows
            .iter()
            .position(|workflow| workflow.get("id").and_then(Value::as_str) == Some(workflow_id));
        let Some(position) = position else {
            return Ok(());
        };
        if !crate::workflows::js_truthy(
            workflows[position]
                .get("schedule_enabled")
                .unwrap_or(&Value::Null),
        ) {
            return Ok(());
        }
        if let Value::Object(map) = &mut workflows[position] {
            map.insert("schedule_enabled".to_owned(), Value::Bool(false));
            map.insert("updated_at".to_owned(), Value::String(now.clone()));
        }
        self.conn.execute(
            SAVE_STATE_NAMESPACE_SQL,
            params!["saved_workflows", Value::Array(workflows).to_string(), now],
        )?;
        Ok(())
    }

    /// `store.listChannelBindings(userId?)` do Node, mais recentes primeiro.
    pub fn list_channel_bindings(&self, user_id: Option<&str>) -> Result<Value, StorageError> {
        let mut bindings = Vec::new();
        match user_id {
            Some(user_id) => {
                let mut stmt = self.conn.prepare(LIST_CHANNEL_BINDINGS_BY_USER_SQL)?;
                let rows = stmt.query_map([user_id], row_to_channel_binding)?;
                for row in rows {
                    bindings.push(row?);
                }
            }
            None => {
                let mut stmt = self.conn.prepare(LIST_CHANNEL_BINDINGS_SQL)?;
                let rows = stmt.query_map([], row_to_channel_binding)?;
                for row in rows {
                    bindings.push(row?);
                }
            }
        }
        Ok(Value::Array(bindings))
    }

    /// `ChannelGatewayService.upsertBinding` + `upsertChannelBinding` do store:
    /// valida provider/chat externo (mensagens literais do Node) e grava.
    pub fn upsert_channel_binding(&self, input: &Value) -> Result<Value, BrainError> {
        let provider = string_or(input.get("provider"), "")
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            provider.as_str(),
            "telegram" | "discord" | "slack" | "whatsapp"
        ) {
            return Err(BrainError::Message(
                "Canal inválido. Suportados: telegram, discord, slack, whatsapp.".to_owned(),
            ));
        }
        let external_chat_id = string_or(input.get("external_chat_id"), "")
            .trim()
            .to_owned();
        if external_chat_id.is_empty() || !is_safe_external_chat_id(&external_chat_id) {
            return Err(BrainError::Message(
                "Informe um identificador válido de chat/canal externo (sem espaços ou caracteres especiais)."
                    .to_owned(),
            ));
        }

        let now = self.now_iso()?;
        let provided_id = match input.get("id") {
            Some(value) if crate::workflows::js_truthy(value) => Some(js_string(value)),
            _ => None,
        };
        let id = match provided_id {
            Some(id) => js_slice(&id, 80),
            None => js_slice(&format!("chn_{}_{}", provider, self.random_hex(4)?), 80),
        };
        let existing = self
            .conn
            .query_row(
                "SELECT last_message_at, created_at FROM channel_bindings WHERE id = ?1",
                [&id],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        let (last_message_at, created_at) = match existing {
            Some((last_message_at, created_at)) => (
                last_message_at.filter(|value| !value.is_empty()),
                created_at,
            ),
            None => (None, now.clone()),
        };

        let user_id = js_slice(&string_or(input.get("user_id"), "admin"), 80);
        let label = js_slice(
            &string_or(input.get("label"), &format!("{provider} binding")),
            120,
        );
        let external_chat_id = js_slice(&external_chat_id, 160);
        let agent_role = js_slice(&string_or(input.get("agent_role"), "calmon_master"), 80);
        let workspace_slug = js_slice(&string_or(input.get("workspace_slug"), "default"), 80);
        let webhook_secret_hint = js_slice(&string_or(input.get("webhook_secret_hint"), ""), 40);
        let enabled = enabled_value(input.get("enabled"));
        let updated_at = now;

        self.conn.execute(
            UPSERT_CHANNEL_BINDING_SQL,
            params![
                &id,
                &user_id,
                &provider,
                &label,
                &external_chat_id,
                &agent_role,
                &workspace_slug,
                &webhook_secret_hint,
                if enabled { 1 } else { 0 },
                last_message_at,
                &created_at,
                &updated_at,
            ],
        )?;

        let mut out = Map::new();
        out.insert("id".to_owned(), Value::String(id));
        out.insert("user_id".to_owned(), Value::String(user_id));
        out.insert("provider".to_owned(), Value::String(provider));
        out.insert("label".to_owned(), Value::String(label));
        out.insert(
            "external_chat_id".to_owned(),
            Value::String(external_chat_id),
        );
        out.insert("agent_role".to_owned(), Value::String(agent_role));
        out.insert("workspace_slug".to_owned(), Value::String(workspace_slug));
        out.insert(
            "webhook_secret_hint".to_owned(),
            Value::String(webhook_secret_hint),
        );
        out.insert("enabled".to_owned(), Value::Bool(enabled));
        out.insert(
            "last_message_at".to_owned(),
            last_message_at.map(Value::String).unwrap_or(Value::Null),
        );
        out.insert("created_at".to_owned(), Value::String(created_at));
        out.insert("updated_at".to_owned(), Value::String(updated_at));
        Ok(Value::Object(out))
    }

    /// `deleteChannelBinding(id, userId)` do store.
    pub fn delete_channel_binding(
        &self,
        id: &str,
        user_id: Option<&str>,
    ) -> Result<bool, StorageError> {
        let changes = match user_id {
            Some(user_id) => self.conn.execute(
                "DELETE FROM channel_bindings WHERE id = ?1 AND user_id = ?2",
                params![id, user_id],
            )?,
            None => self
                .conn
                .execute("DELETE FROM channel_bindings WHERE id = ?1", [id])?,
        };
        Ok(changes > 0)
    }

    /// `getDatabaseHealth()` do store do Node: journal mode, `quick_check(1)`,
    /// tamanho do arquivo principal e integridade.
    pub fn database_health(&self) -> Result<Value, StorageError> {
        let journal_mode: String = self
            .conn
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
        self.conn
            .execute_batch(&format!("VACUUM INTO '{literal}'"))?;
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

    /// `listBackups()` do store do Node: arquivos `.db` de `{dataDir}/backups`,
    /// ordenados pelo `mtime` (o `created_at` do Node) do mais recente para o
    /// mais antigo e cortados em 20. Devolve `{backups_dir, backups}`.
    pub fn list_backups(&self) -> Result<Value, StorageError> {
        let db_path: String = self.conn.query_row(
            "SELECT file FROM pragma_database_list WHERE name = 'main'",
            [],
            |row| row.get(0),
        )?;
        let backups_dir = Path::new(&db_path)
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("backups");
        let mut entries: Vec<Value> = Vec::new();
        if let Ok(read_dir) = std::fs::read_dir(&backups_dir) {
            for entry in read_dir.flatten() {
                let filename = entry.file_name().to_string_lossy().into_owned();
                if !filename.ends_with(".db") {
                    continue;
                }
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                let created_at = metadata
                    .modified()
                    .map(system_time_ms)
                    .map(iso_from_unix_ms)
                    .unwrap_or_default();
                entries.push(serde_json::json!({
                    "filename": filename,
                    "path": entry.path().to_string_lossy(),
                    "size_bytes": metadata.len(),
                    "created_at": created_at,
                }));
            }
        }
        entries.sort_by(|a, b| {
            b.get("created_at")
                .and_then(Value::as_str)
                .unwrap_or("")
                .cmp(a.get("created_at").and_then(Value::as_str).unwrap_or(""))
        });
        entries.truncate(20);
        Ok(serde_json::json!({
            "backups_dir": backups_dir.to_string_lossy(),
            "backups": entries,
        }))
    }

    // ==================== INTERNOS ====================

    fn mcp_servers(&self) -> Result<Vec<Value>, StorageError> {
        let mut stmt = self.conn.prepare(LIST_MCP_SERVERS_SQL)?;
        let rows = stmt.query_map([], row_to_mcp_server)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn mcp_server_by_id(&self, id: &str) -> Result<Option<Value>, StorageError> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM mcp_servers WHERE id = ?1")?;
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
    out.insert(
        "tools".to_owned(),
        parse_json_or_array(row.get("tools_json")?),
    );
    out.insert(
        "last_checked_at".to_owned(),
        match row.get::<_, Option<String>>("last_checked_at")? {
            Some(value) if !value.is_empty() => Value::String(value),
            _ => Value::Null,
        },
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
    out.insert(
        "session_id".to_owned(),
        Value::String(row.get("session_id")?),
    );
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

/// Linha de `scheduled_jobs` no formato do `ScheduledJobModel` do Node.
fn row_to_scheduled_job(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(row.get("id")?));
    out.insert("user_id".to_owned(), Value::String(row.get("user_id")?));
    out.insert("name".to_owned(), Value::String(row.get("name")?));
    out.insert("cron_expr".to_owned(), Value::String(row.get("cron_expr")?));
    out.insert(
        "target_type".to_owned(),
        Value::String(row.get("target_type")?),
    );
    out.insert(
        "target_ref".to_owned(),
        Value::String(row.get("target_ref")?),
    );
    out.insert(
        "payload_json".to_owned(),
        Value::String(
            row.get::<_, String>("payload_json")
                .unwrap_or_else(|_| "{}".to_owned()),
        ),
    );
    out.insert(
        "enabled".to_owned(),
        Value::Bool(row.get::<_, i64>("enabled")? != 0),
    );
    out.insert(
        "last_run_at".to_owned(),
        match row.get::<_, Option<String>>("last_run_at")? {
            Some(value) if !value.is_empty() => Value::String(value),
            _ => Value::Null,
        },
    );
    out.insert(
        "last_status".to_owned(),
        match row.get::<_, Option<String>>("last_status")? {
            Some(value) if !value.is_empty() => Value::String(value),
            _ => Value::Null,
        },
    );
    out.insert(
        "next_run_at".to_owned(),
        match row.get::<_, Option<String>>("next_run_at")? {
            Some(value) if !value.is_empty() => Value::String(value),
            _ => Value::Null,
        },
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

/// Linha de `channel_bindings` no formato do `ChannelBindingModel` do Node.
fn row_to_channel_binding(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(row.get("id")?));
    out.insert("user_id".to_owned(), Value::String(row.get("user_id")?));
    out.insert("provider".to_owned(), Value::String(row.get("provider")?));
    out.insert("label".to_owned(), Value::String(row.get("label")?));
    out.insert(
        "external_chat_id".to_owned(),
        Value::String(row.get("external_chat_id")?),
    );
    out.insert(
        "agent_role".to_owned(),
        Value::String(row.get("agent_role")?),
    );
    out.insert(
        "workspace_slug".to_owned(),
        Value::String(row.get("workspace_slug")?),
    );
    out.insert(
        "webhook_secret_hint".to_owned(),
        Value::String(
            row.get::<_, String>("webhook_secret_hint")
                .unwrap_or_default(),
        ),
    );
    out.insert(
        "enabled".to_owned(),
        Value::Bool(row.get::<_, i64>("enabled")? != 0),
    );
    out.insert(
        "last_message_at".to_owned(),
        match row.get::<_, Option<String>>("last_message_at")? {
            Some(value) if !value.is_empty() => Value::String(value),
            _ => Value::Null,
        },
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
            items
                .iter()
                .find(|item| item.get("id").and_then(Value::as_str) == Some(id))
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

/// `JSON.stringify(input.payload || {})` da rota (só objeto/array passam).
fn payload_json(value: Option<&Value>) -> String {
    match value {
        Some(value @ (Value::Object(_) | Value::Array(_))) => value.to_string(),
        _ => "{}".to_owned(),
    }
}

/// `input.enabled !== false`.
fn enabled_value(value: Option<&Value>) -> bool {
    !matches!(value, Some(Value::Bool(false)))
}

/// `SAFE_EXTERNAL_CHAT_ID_RE` (`^[@a-zA-Z0-9._:+-]{1,128}$`).
fn is_safe_external_chat_id(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || matches!(character, '@' | '.' | '_' | ':' | '+' | '-')
        })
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
        Err(_) => return Err(
            "Endereço inválido. Use algo como http://localhost:3000 ou https://meu-cerebro.ts.net"
                .to_owned(),
        ),
    };
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Use apenas conexões http:// (rede local) ou https:// (remoto).".to_owned());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Não inclua usuário ou senha no endereço do servidor.".to_owned());
    }
    let hostname = parsed.host_str().unwrap_or("").to_lowercase();
    if is_blocked_metadata_host(&hostname) {
        return Err("Este endereço reservado não é permitido como servidor de Cérebro.".to_owned());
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

// ==================== CRON DO AGENDADOR ====================

/// Campos já expandidos de um cron de 5 campos
/// (`parseCronExpression` de `server/infra/channelsAndScheduler.ts`).
struct ParsedCron {
    minutes: std::collections::BTreeSet<u32>,
    hours: std::collections::BTreeSet<u32>,
    days_of_month: std::collections::BTreeSet<u32>,
    months: std::collections::BTreeSet<u32>,
    days_of_week: std::collections::BTreeSet<u32>,
    dom_wildcard: bool,
    dow_wildcard: bool,
}

/// `Number(text)` do JS para os campos do cron.
fn js_number(text: &str) -> f64 {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return 0.0;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16)
            .map(|value| value as f64)
            .unwrap_or(f64::NAN);
    }
    match trimmed {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => trimmed.parse::<f64>().unwrap_or(f64::NAN),
    }
}

/// `Number.isInteger`.
fn is_integer(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0
}

/// `parseCronField`: expande `*`, listas, faixas e passos com limites reais.
fn parse_cron_field(
    field: &str,
    min: u32,
    max: u32,
    map_seven_to_zero: bool,
) -> Option<std::collections::BTreeSet<u32>> {
    let trimmed = field.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut result = std::collections::BTreeSet::new();
    for segment in trimmed.split(',') {
        if segment.is_empty() {
            return None;
        }
        let step_parts: Vec<&str> = segment.split('/').collect();
        if step_parts.len() > 2 {
            return None;
        }
        let range_part = step_parts[0];
        let step = if step_parts.len() == 2 {
            js_number(step_parts[1])
        } else {
            1.0
        };
        if !is_integer(step) || step < 1.0 || step > (max - min + 1) as f64 {
            return None;
        }
        let step = step as u32;

        let (start, end) = if range_part == "*" {
            (min as f64, max as f64)
        } else if range_part.contains('-') {
            let bounds: Vec<&str> = range_part.split('-').collect();
            if bounds.len() != 2 {
                return None;
            }
            let start = js_number(bounds[0]);
            let end = js_number(bounds[1]);
            if !is_integer(start) || !is_integer(end) || start > end {
                return None;
            }
            (start, end)
        } else {
            let exact = js_number(range_part);
            if !is_integer(exact) {
                return None;
            }
            (
                exact,
                if step_parts.len() == 2 {
                    max as f64
                } else {
                    exact
                },
            )
        };

        if start < min as f64 || end > max as f64 {
            return None;
        }
        let mut value = start as u32;
        let end = end as u32;
        while value <= end {
            result.insert(if map_seven_to_zero && value == 7 {
                0
            } else {
                value
            });
            value += step;
        }
    }
    if result.is_empty() {
        None
    } else {
        Some(result)
    }
}

/// `parseCronExpression` (5 campos: minuto, hora, dia, mês, dia-da-semana).
fn parse_cron_expression(expr: &str) -> Option<ParsedCron> {
    let parts: Vec<&str> = expr.trim().split_whitespace().collect();
    if parts.len() != 5 {
        return None;
    }
    Some(ParsedCron {
        minutes: parse_cron_field(parts[0], 0, 59, false)?,
        hours: parse_cron_field(parts[1], 0, 23, false)?,
        days_of_month: parse_cron_field(parts[2], 1, 31, false)?,
        months: parse_cron_field(parts[3], 1, 12, false)?,
        days_of_week: parse_cron_field(parts[4], 0, 7, true)?,
        dom_wildcard: parts[2] == "*",
        dow_wildcard: parts[4] == "*",
    })
}

/// `isValidCronExpression`: valida a expressão e as faixas de cada campo.
fn is_valid_cron_expression(expr: &str) -> bool {
    parse_cron_expression(expr).is_some()
}

/// `(y, m, d, h, min)` de `"YYYY-MM-DDTHH:MM:SS.SSS"` (hora local do SQLite).
fn parse_local_stamp(text: &str) -> Option<(i128, u32, u32, u32, u32)> {
    if text.len() < 16 {
        return None;
    }
    let year: i128 = text.get(0..4)?.parse().ok()?;
    let month: u32 = text.get(5..7)?.parse().ok()?;
    let day: u32 = text.get(8..10)?.parse().ok()?;
    let hour: u32 = text.get(11..13)?.parse().ok()?;
    let minute: u32 = text.get(14..16)?.parse().ok()?;
    Some((year, month, day, hour, minute))
}

/// Dias desde 1970-01-01 para uma data civil (algoritmo de Hinnant).
fn days_from_civil(year: i128, month: u32, day: u32) -> i128 {
    let year = year - if month <= 2 { 1 } else { 0 };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_index = if month > 2 { month - 3 } else { month + 9 } as i128;
    let day_of_year = (153 * month_index + 2) / 5 + day as i128 - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Data civil `(ano, mês, dia)` a partir dos dias desde 1970-01-01.
fn civil_from_days(days: i128) -> (i128, u32, u32) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    (
        if month <= 2 { year + 1 } else { year },
        month as u32,
        day as u32,
    )
}

/// Milissegundos desde a época (aceita instantes anteriores a 1970).
fn system_time_ms(time: SystemTime) -> i128 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(elapsed) => elapsed.as_millis() as i128,
        Err(error) => -(error.duration().as_millis() as i128),
    }
}

/// `Date#toISOString()` a partir de milissegundos desde a época.
fn iso_from_unix_ms(ms: i128) -> String {
    let seconds = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let second_of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = second_of_day / 3600;
    let minute = (second_of_day % 3600) / 60;
    let second = second_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

impl BrainRepository {
    /// `computeNextRunIso(cronExpr, fromMs)` do Node.
    ///
    /// O Node itera o `Date` no fuso local do processo; aqui o SQLite fornece a
    /// hora local do SO e converte o resultado de volta para UTC (respeitando
    /// o offset/DST do instante encontrado). Cron inválido cai no fallback do
    /// Node (`fromMs + 1h`) e a varredura sem casamento em 366 dias devolve
    /// `fromMs + 24h`.
    fn compute_next_run_iso(&self, cron_expr: &str) -> Result<String, StorageError> {
        let Some(parsed) = parse_cron_expression(cron_expr) else {
            return self.next_run_fallback("+1 hour");
        };
        let local_now: String = self.conn.query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%f', 'now', 'localtime')",
            [],
            |row| row.get(0),
        )?;
        let Some((year, month, day, hour, minute)) = parse_local_stamp(&local_now) else {
            return self.next_run_fallback("+1 hour");
        };

        // Próximo minuto cheio, contado em minutos de calendário local.
        let mut cursor =
            days_from_civil(year, month, day) * 1440 + (hour * 60 + minute) as i128 + 1;
        let max_limit = cursor + 366 * 24 * 60;
        while cursor <= max_limit {
            let days = cursor.div_euclid(1440);
            let minute_of_day = cursor.rem_euclid(1440);
            let (cursor_year, cursor_month, cursor_day) = civil_from_days(days);
            let cursor_hour = (minute_of_day / 60) as u32;
            let cursor_minute = (minute_of_day % 60) as u32;
            let day_of_week = (days + 4).rem_euclid(7) as u32;

            if !parsed.months.contains(&cursor_month) {
                let (next_year, next_month) = if cursor_month == 12 {
                    (cursor_year + 1, 1)
                } else {
                    (cursor_year, cursor_month + 1)
                };
                cursor = days_from_civil(next_year, next_month, 1) * 1440;
                continue;
            }
            let day_matches = if parsed.dom_wildcard && parsed.dow_wildcard {
                true
            } else if parsed.dom_wildcard {
                parsed.days_of_week.contains(&day_of_week)
            } else if parsed.dow_wildcard {
                parsed.days_of_month.contains(&cursor_day)
            } else {
                parsed.days_of_month.contains(&cursor_day)
                    || parsed.days_of_week.contains(&day_of_week)
            };
            if !day_matches {
                cursor = (days + 1) * 1440;
                continue;
            }
            if !parsed.hours.contains(&cursor_hour) {
                cursor = (cursor.div_euclid(60) + 1) * 60;
                continue;
            }
            if !parsed.minutes.contains(&cursor_minute) {
                cursor += 1;
                continue;
            }
            let local = format!(
                "{cursor_year:04}-{cursor_month:02}-{cursor_day:02}T{cursor_hour:02}:{cursor_minute:02}:00"
            );
            return Ok(self.conn.query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?1, 'utc')",
                [local],
                |row| row.get(0),
            )?);
        }
        self.next_run_fallback("+1 day")
    }

    /// Fallback do `computeNextRunIso` relativo ao agora do SQLite.
    fn next_run_fallback(&self, modifier: &str) -> Result<String, StorageError> {
        Ok(self.conn.query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?1)",
            [modifier],
            |row| row.get(0),
        )?)
    }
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
        CREATE TABLE scheduled_jobs (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT 'admin',
          name TEXT NOT NULL, cron_expr TEXT NOT NULL,
          target_type TEXT NOT NULL DEFAULT 'agent_prompt', target_ref TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1,
          last_run_at TEXT, last_status TEXT, next_run_at TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE channel_bindings (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT 'admin',
          provider TEXT NOT NULL, label TEXT NOT NULL, external_chat_id TEXT NOT NULL,
          agent_role TEXT NOT NULL DEFAULT 'calmon_master',
          workspace_slug TEXT NOT NULL DEFAULT 'default',
          webhook_secret_hint TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
          last_message_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE app_state_snapshots (
          namespace TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL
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
        assert!(
            matches!(missing, BrainError::Message(message) if message == "Cérebro não encontrado.")
        );
        let local = repo
            .delete_brain_profile("brain_local_primary")
            .unwrap_err();
        assert!(matches!(local, BrainError::Message(message) if message.contains("local padrão")));

        let audits: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM audit_logs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(audits, 2);
    }

    #[test]
    fn perfil_atualiza_saude_e_devolve_envelope() {
        let (_dir, repo) = seeded();
        let updated = repo
            .update_brain_profile_health(
                "brain_local_primary",
                "online",
                Some(3),
                "2026-01-02T00:00:00.000Z",
            )
            .unwrap();
        assert_eq!(updated["profile"]["id"], "brain_local_primary");
        assert_eq!(updated["profile"]["status"], "online");
        assert_eq!(updated["profile"]["latencyMs"], 3);
        assert_eq!(
            updated["profile"]["lastCheckedAt"],
            "2026-01-02T00:00:00.000Z"
        );
        assert_eq!(updated["profiles"].as_array().unwrap().len(), 1);

        let offline = repo
            .update_brain_profile_health(
                "brain_local_primary",
                "offline",
                None,
                "2026-01-03T00:00:00.000Z",
            )
            .unwrap();
        assert_eq!(offline["profile"]["status"], "offline");
        assert_eq!(offline["profile"]["latencyMs"], Value::Null);

        let missing = repo
            .update_brain_profile_health("brain_x", "online", Some(1), "2026-01-04T00:00:00.000Z")
            .unwrap_err();
        assert!(
            matches!(missing, BrainError::Message(message) if message == "Cérebro não encontrado.")
        );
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
        assert_eq!(
            repo.list_mcp_servers().unwrap()["servers"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        let builtin = repo.delete_mcp_server("mcp_builtin").unwrap_err();
        assert!(matches!(builtin, BrainError::Message(message) if message.contains("nativos")));
        let missing = repo.toggle_mcp_server_approval("mcp_x", true).unwrap_err();
        assert!(
            matches!(missing, BrainError::Message(message) if message == "Servidor MCP não encontrado.")
        );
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
        assert!(
            matches!(missing, BrainError::Message(message) if message == "Servidor MCP não encontrado.")
        );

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
        assert_eq!(
            repo.list_mcp_servers().unwrap()["logs"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        let health = repo.database_health().unwrap();
        assert_eq!(health["ok"], true);
        assert_eq!(health["integrity"], "ok");
        assert_eq!(health["journalMode"], "wal");
        assert!(health["dbSizeBytes"].as_u64().unwrap() > 0);

        let backup = repo.create_sqlite_backup().unwrap();
        assert!(backup["filename"]
            .as_str()
            .unwrap()
            .starts_with("brain-backup-"));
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
    fn cron_valida_faixas_e_calcula_a_proxima_execucao() {
        for valid in [
            "*/15 * * * *",
            "0 9 * * 1-5",
            "0 0 1 1 *",
            "5,10 8-18/2 * * 7",
        ] {
            assert!(is_valid_cron_expression(valid), "{valid}");
        }
        for invalid in [
            "",
            "* * * *",
            "60 * * * *",
            "* 24 * * *",
            "* * 0 * *",
            "* * * 13 *",
            "x * * * *",
            "*/0 * * * *",
            "*/61 * * * *",
            "1-0 * * * *",
        ] {
            assert!(!is_valid_cron_expression(invalid), "{invalid}");
        }
        // Dias ↔ data civil (Hinnant) e ISO da época.
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(iso_from_unix_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            iso_from_unix_ms(1_700_000_000_123),
            "2023-11-14T22:13:20.123Z"
        );

        let (_dir, repo) = seeded();
        let next = repo.compute_next_run_iso("*/5 * * * *").unwrap();
        assert!(next.ends_with('Z'), "{next}");
        assert_eq!(next.len(), 24, "{next}");
        // Cron inválido cai no fallback do Node (agora + 1h).
        let fallback = repo.compute_next_run_iso("invalido").unwrap();
        assert!(fallback.ends_with('Z'));
    }

    #[test]
    fn agendador_crud_isola_por_usuario_e_preserva_campos() {
        let (_dir, repo) = seeded();
        let job = repo
            .upsert_scheduled_job(&json!({
                "user_id": "ana",
                "name": "Resumo diário",
                "cron_expr": "*/15 * * * *",
                "target_type": "agent_prompt",
                "target_ref": "resuma o dia",
                "payload": {"canal": "email"},
                "enabled": true,
            }))
            .unwrap();
        assert!(job["id"].as_str().unwrap().starts_with("job_"));
        assert_eq!(job["user_id"], "ana");
        assert_eq!(job["enabled"], true);
        assert_eq!(
            serde_json::from_str::<Value>(job["payload_json"].as_str().unwrap()).unwrap(),
            json!({"canal": "email"})
        );
        assert!(job["next_run_at"].as_str().unwrap().ends_with('Z'));
        assert_eq!(job["last_run_at"], Value::Null);
        assert_eq!(job["last_status"], Value::Null);

        let id = job["id"].as_str().unwrap().to_owned();
        let updated = repo
            .upsert_scheduled_job(&json!({
                "id": id,
                "user_id": "ana",
                "name": "Resumo novo",
                "cron_expr": "0 9 * * *",
                "target_type": "workflow",
                "target_ref": "wf_1",
                "enabled": false,
            }))
            .unwrap();
        assert_eq!(updated["id"], job["id"]);
        assert_eq!(updated["name"], "Resumo novo");
        assert_eq!(updated["enabled"], false);
        assert_eq!(updated["created_at"], job["created_at"]);

        // Isolamento por dono.
        repo.upsert_scheduled_job(&json!({
            "user_id": "bia", "name": "Outra", "cron_expr": "0 8 * * *", "target_ref": "x"
        }))
        .unwrap();
        assert_eq!(
            repo.list_scheduled_jobs(Some("ana"))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            repo.list_scheduled_jobs(Some("bia"))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            repo.list_scheduled_jobs(None)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(!repo.delete_scheduled_job(&id, Some("bia")).unwrap());
        assert!(repo.delete_scheduled_job(&id, Some("ana")).unwrap());
        assert!(!repo.delete_scheduled_job(&id, Some("ana")).unwrap());

        // Validações literais do serviço Node, na mesma ordem.
        let invalid_cron = repo
            .upsert_scheduled_job(
                &json!({"name": "x", "cron_expr": "99 * * * *", "target_ref": "y"}),
            )
            .unwrap_err();
        assert!(
            matches!(invalid_cron, BrainError::Message(message) if message.starts_with("Expressão cron inválida"))
        );
        let missing_name = repo
            .upsert_scheduled_job(
                &json!({"name": "  ", "cron_expr": "* * * * *", "target_ref": "y"}),
            )
            .unwrap_err();
        assert!(
            matches!(missing_name, BrainError::Message(message) if message == "Informe um nome para a rotina agendada.")
        );
        let missing_target = repo
            .upsert_scheduled_job(&json!({"name": "x", "cron_expr": "* * * * *", "target_ref": ""}))
            .unwrap_err();
        assert!(
            matches!(missing_target, BrainError::Message(message) if message.starts_with("Informe o destino"))
        );
    }

    #[test]
    fn deletar_rotina_de_fluxo_desliga_o_agendamento_do_fluxo() {
        let (_dir, repo) = seeded();
        repo.connection()
            .execute(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3)",
                [
                    "saved_workflows",
                    json!([
                        {"id": "wf_1", "schedule_enabled": true, "updated_at": "2026-01-01T00:00:00.000Z"},
                        {"id": "wf_2", "schedule_enabled": true}
                    ])
                    .to_string()
                    .as_str(),
                    "2026-01-01T00:00:00.000Z",
                ],
            )
            .unwrap();
        let job = repo
            .upsert_scheduled_job(&json!({
                "user_id": "ana", "name": "Fluxo", "cron_expr": "0 9 * * *",
                "target_type": "workflow", "target_ref": "wf_1"
            }))
            .unwrap();
        let id = job["id"].as_str().unwrap().to_owned();
        assert!(repo.delete_scheduled_job(&id, Some("ana")).unwrap());

        let payload: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'saved_workflows'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let workflows: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(workflows[0]["schedule_enabled"], false);
        assert_eq!(workflows[1]["schedule_enabled"], true);
    }

    #[test]
    fn canais_crud_valida_e_isola_por_usuario() {
        let (_dir, repo) = seeded();
        let binding = repo
            .upsert_channel_binding(&json!({
                "user_id": "ana",
                "provider": " Telegram ",
                "label": "",
                "external_chat_id": " @canal_1 ",
                "webhook_secret_hint": "CHANNEL_TELEGRAM_WEBHOOK_SECRET pendente",
            }))
            .unwrap();
        assert!(binding["id"].as_str().unwrap().starts_with("chn_telegram_"));
        assert_eq!(binding["provider"], "telegram");
        assert_eq!(binding["external_chat_id"], "@canal_1");
        assert_eq!(binding["label"], "telegram binding");
        assert_eq!(binding["agent_role"], "calmon_master");
        assert_eq!(binding["workspace_slug"], "default");
        assert_eq!(binding["enabled"], true);
        assert_eq!(binding["last_message_at"], Value::Null);
        let id = binding["id"].as_str().unwrap().to_owned();

        let updated = repo
            .upsert_channel_binding(&json!({
                "id": id,
                "user_id": "ana",
                "provider": "telegram",
                "label": "Principal",
                "external_chat_id": "canal_2",
                "enabled": false,
            }))
            .unwrap();
        assert_eq!(updated["label"], "Principal");
        assert_eq!(updated["external_chat_id"], "canal_2");
        assert_eq!(updated["enabled"], false);
        assert_eq!(updated["created_at"], binding["created_at"]);

        repo.upsert_channel_binding(&json!({
            "user_id": "bia", "provider": "slack", "external_chat_id": "C123"
        }))
        .unwrap();
        assert_eq!(
            repo.list_channel_bindings(Some("ana"))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            repo.list_channel_bindings(Some("bia"))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            repo.list_channel_bindings(None)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(!repo.delete_channel_binding(&id, Some("bia")).unwrap());
        assert!(repo.delete_channel_binding(&id, Some("ana")).unwrap());
        assert!(!repo.delete_channel_binding(&id, Some("ana")).unwrap());

        let invalid_provider = repo
            .upsert_channel_binding(&json!({"provider": "email", "external_chat_id": "x"}))
            .unwrap_err();
        assert!(
            matches!(invalid_provider, BrainError::Message(message) if message == "Canal inválido. Suportados: telegram, discord, slack, whatsapp.")
        );
        let invalid_chat = repo
            .upsert_channel_binding(
                &json!({"provider": "telegram", "external_chat_id": "tem espaço"}),
            )
            .unwrap_err();
        assert!(
            matches!(invalid_chat, BrainError::Message(message) if message.starts_with("Informe um identificador válido"))
        );
    }

    #[test]
    fn backups_listam_arquivos_db_do_diretorio() {
        let (dir, repo) = seeded();
        let listed = repo.list_backups().unwrap();
        assert_eq!(listed["backups"].as_array().unwrap().len(), 0);
        assert!(listed["backups_dir"].as_str().unwrap().ends_with("backups"));

        let backup = repo.create_sqlite_backup().unwrap();
        // Arquivo que não é `.db` é ignorado pelo filtro do Node.
        std::fs::write(dir.path().join("backups").join("nota.txt"), "x").unwrap();
        let listed = repo.list_backups().unwrap();
        let entries = listed["backups"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["filename"], backup["filename"]);
        assert!(entries[0]["size_bytes"].as_u64().unwrap() > 0);
        assert!(entries[0]["created_at"].as_str().unwrap().ends_with('Z'));
    }

    #[test]
    fn validacoes_espelham_o_express() {
        let (_dir, repo) = seeded();
        let short = repo
            .add_brain_profile(&json!({"name": "x", "baseUrl": "http://localhost:1"}))
            .unwrap_err();
        assert!(
            matches!(short, BrainError::Message(message) if message.starts_with("Informe um nome amigável"))
        );
        let external = repo
            .add_brain_profile(&json!({"name": "Remoto", "baseUrl": "http://example.com"}))
            .unwrap_err();
        assert!(
            matches!(external, BrainError::Message(message) if message.starts_with("Servidores externos"))
        );
        let metadata = repo
            .add_brain_profile(&json!({"name": "Meta", "baseUrl": "http://169.254.169.254"}))
            .unwrap_err();
        assert!(matches!(metadata, BrainError::Message(message) if message.contains("reservado")));
        let shell = repo
            .add_mcp_server(&json!({"name": "Shell", "transport": "stdio", "endpoint": "bash; rm"}))
            .unwrap_err();
        assert!(
            matches!(shell, BrainError::Message(message) if message.contains("operadores de shell"))
        );
    }

    #[test]
    fn identidade_aplica_trim_e_mantem_valor_vazio() {
        let (_dir, repo) = seeded();
        let updated = repo
            .update_identity(&json!({"name": "  Novo Nome  ", "assistant_name": "  "}))
            .unwrap();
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
