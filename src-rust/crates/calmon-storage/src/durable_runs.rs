//! Repositório de execuções duráveis (`server/brain/repos/durableRunsRepo.ts`).
//!
//! Porta as tabelas `agent_runs`, `agent_run_steps`, `run_artifacts` e
//! `sandbox_sessions` (migração v3 de `server/brain/models.ts`), com as
//! mesmas normalizações de campo (cortes, defaults, ids `run_<base36>_<hex6>`)
//! e a mesma semântica de ordenação/limites do repositório Node. O schema é
//! criado pelo Node; este módulo só lê/escreve as tabelas existentes.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags, Row};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::workflows::js_slice;
use crate::StorageError;

/// Limite default de `listAgentRuns` no repositório Node.
pub const DEFAULT_RUNS_LIMIT: i64 = 40;
/// Teto de `listAgentRuns` (clamp 1..200).
pub const MAX_RUNS_LIMIT: i64 = 200;
/// Limite default de `listSandboxSessions`.
pub const DEFAULT_SANDBOX_LIMIT: i64 = 30;
/// Teto de `listSandboxSessions` (clamp 1..100).
pub const MAX_SANDBOX_LIMIT: i64 = 100;

const AGENT_RUN_COLUMNS: &str = "id, session_id, user_id, agent_role, agent_name, prompt, status, \
    model_used, execution_mode, current_step_index, total_steps, final_summary, checkpoint_json, \
    error_message, started_at, updated_at, finished_at";

const AGENT_RUN_STEP_COLUMNS: &str = "id, run_id, step_index, kind, title, status, duration_ms, \
    input_summary, output_summary, checkpoint_payload_json, started_at, finished_at";

const RUN_ARTIFACT_COLUMNS: &str = "id, run_id, session_id, user_id, title, kind, mime_type, \
    storage_driver, storage_key, size_bytes, sha256, preview_text, created_at";

const SANDBOX_SESSION_COLUMNS: &str = "id, user_id, run_id, driver, command, cwd, status, \
    exit_code, stdout_excerpt, stderr_excerpt, duration_ms, created_at";

/// Execução de agente persistida (`AgentRunModel`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentRun {
    pub id: String,
    pub session_id: String,
    pub user_id: String,
    pub agent_role: String,
    pub agent_name: String,
    pub prompt: String,
    pub status: String,
    pub model_used: String,
    pub execution_mode: String,
    pub current_step_index: i64,
    pub total_steps: i64,
    pub final_summary: String,
    pub checkpoint_json: String,
    pub error_message: Option<String>,
    pub started_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

/// Passo granular de uma execução (`AgentRunStepModel`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentRunStep {
    pub id: String,
    pub run_id: String,
    pub step_index: i64,
    pub kind: String,
    pub title: String,
    pub status: String,
    pub duration_ms: i64,
    pub input_summary: String,
    pub output_summary: String,
    pub checkpoint_payload_json: String,
    pub started_at: String,
    pub finished_at: Option<String>,
}

/// Artefato produzido por uma execução (`RunArtifactModel`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunArtifact {
    pub id: String,
    pub run_id: String,
    pub session_id: String,
    pub user_id: String,
    pub title: String,
    pub kind: String,
    pub mime_type: String,
    pub storage_driver: String,
    pub storage_key: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub preview_text: String,
    pub created_at: String,
}

/// Sessão de comando executada no sandbox (`SandboxSessionModel`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SandboxSession {
    pub id: String,
    pub user_id: String,
    pub run_id: Option<String>,
    pub driver: String,
    pub command: String,
    pub cwd: String,
    pub status: String,
    pub exit_code: Option<i64>,
    pub stdout_excerpt: String,
    pub stderr_excerpt: String,
    pub duration_ms: i64,
    pub created_at: String,
}

/// Entrada de `createAgentRun`.
#[derive(Debug, Clone, Default)]
pub struct CreateAgentRunInput {
    pub id: Option<String>,
    pub session_id: String,
    pub user_id: String,
    pub agent_role: String,
    pub agent_name: String,
    pub prompt: String,
    pub status: Option<String>,
    pub model_used: Option<String>,
    pub execution_mode: Option<String>,
    pub total_steps: Option<i64>,
    /// Checkpoint inicial; ausente vira `{}`.
    pub checkpoint: Option<Value>,
}

/// Patch parcial de `updateAgentRun` (campos ausentes preservam o valor atual).
///
/// `error_message` é tri-estado como no objeto do Node: `None` não altera,
/// `Some(None)` limpa a coluna (`null`) e `Some(Some(msg))` grava a mensagem.
#[derive(Debug, Clone, Default)]
pub struct UpdateAgentRunPatch {
    pub status: Option<String>,
    pub model_used: Option<String>,
    pub execution_mode: Option<String>,
    pub current_step_index: Option<i64>,
    pub total_steps: Option<i64>,
    pub final_summary: Option<String>,
    pub checkpoint: Option<Value>,
    pub error_message: Option<Option<String>>,
    pub finished_at: Option<String>,
}

/// Entrada de `appendAgentRunStep`.
#[derive(Debug, Clone)]
pub struct AppendRunStepInput {
    pub id: Option<String>,
    pub run_id: String,
    pub step_index: i64,
    pub kind: String,
    pub title: String,
    pub status: Option<String>,
    pub duration_ms: Option<i64>,
    pub input_summary: Option<String>,
    pub output_summary: Option<String>,
    pub checkpoint_payload: Option<Value>,
    pub finished_at: Option<String>,
}

/// Patch de `updateAgentRunStep`.
#[derive(Debug, Clone, Default)]
pub struct UpdateRunStepPatch {
    pub status: Option<String>,
    pub duration_ms: Option<i64>,
    pub output_summary: Option<String>,
    pub checkpoint_payload: Option<Value>,
    pub finished_at: Option<String>,
}

/// Entrada de `recordRunArtifact`.
#[derive(Debug, Clone)]
pub struct RecordRunArtifactInput {
    pub id: Option<String>,
    pub run_id: String,
    pub session_id: String,
    pub user_id: String,
    pub title: String,
    pub kind: String,
    pub mime_type: String,
    pub storage_driver: String,
    pub storage_key: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub preview_text: Option<String>,
}

/// Entrada de `recordSandboxSession`.
#[derive(Debug, Clone)]
pub struct RecordSandboxSessionInput {
    pub id: Option<String>,
    pub user_id: String,
    pub run_id: Option<String>,
    pub driver: String,
    pub command: String,
    pub cwd: String,
    pub status: String,
    pub exit_code: Option<i64>,
    pub stdout_excerpt: String,
    pub stderr_excerpt: String,
    pub duration_ms: i64,
}

pub struct DurableRunsRepository {
    conn: Connection,
}

impl DurableRunsRepository {
    /// Abre `path` somente para leitura (rotas GET do runtime).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita (só sob lease no runtime ou em teste).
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

    // ------------------------------------------------------------ agent_runs

    /// `createAgentRun`: insere com os defaults e cortes do Node.
    pub fn create_agent_run(&self, input: CreateAgentRunInput) -> Result<AgentRun, StorageError> {
        let now = self.now_iso()?;
        let id = input
            .id
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| generated_id("run_"));
        let record = AgentRun {
            id: js_slice(&id, 80),
            session_id: js_slice(&non_empty_or(&input.session_id, "default"), 120),
            user_id: js_slice(&non_empty_or(&input.user_id, "admin"), 80),
            agent_role: js_slice(&non_empty_or(&input.agent_role, "calmon_master"), 80),
            agent_name: js_slice(&non_empty_or(&input.agent_name, "Calmon IA"), 80),
            prompt: js_slice(&input.prompt, 8000),
            status: non_empty_or(input.status.as_deref().unwrap_or("queued"), "queued"),
            model_used: js_slice(input.model_used.as_deref().unwrap_or(""), 120),
            execution_mode: js_slice(
                &non_empty_or(input.execution_mode.as_deref().unwrap_or(""), "hybrid"),
                40,
            ),
            current_step_index: 0,
            total_steps: input.total_steps.unwrap_or(0).max(0),
            final_summary: String::new(),
            checkpoint_json: stringify_checkpoint(input.checkpoint.as_ref()),
            error_message: None,
            started_at: now.clone(),
            updated_at: now,
            finished_at: None,
        };
        self.conn.execute(
            "INSERT INTO agent_runs (
                id, session_id, user_id, agent_role, agent_name, prompt, status,
                model_used, execution_mode, current_step_index, total_steps,
                final_summary, checkpoint_json, error_message, started_at, updated_at, finished_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                &record.id,
                &record.session_id,
                &record.user_id,
                &record.agent_role,
                &record.agent_name,
                &record.prompt,
                &record.status,
                &record.model_used,
                &record.execution_mode,
                record.current_step_index,
                record.total_steps,
                &record.final_summary,
                &record.checkpoint_json,
                &record.error_message,
                &record.started_at,
                &record.updated_at,
                &record.finished_at,
            ],
        )?;
        Ok(record)
    }

    /// `updateAgentRun`: merge parcial sobre a linha existente; `None` se não existir.
    pub fn update_agent_run(
        &self,
        run_id: &str,
        patch: UpdateAgentRunPatch,
    ) -> Result<Option<AgentRun>, StorageError> {
        let Some(existing) = self.get_agent_run(run_id, None)? else {
            return Ok(None);
        };
        let now = self.now_iso()?;
        let mut next = existing;
        if let Some(status) = patch.status {
            next.status = status;
        }
        if let Some(model_used) = patch.model_used {
            next.model_used = js_slice(&model_used, 120);
        }
        if let Some(execution_mode) = patch.execution_mode {
            next.execution_mode = js_slice(&execution_mode, 40);
        }
        if let Some(current_step_index) = patch.current_step_index {
            next.current_step_index = current_step_index.max(0);
        }
        if let Some(total_steps) = patch.total_steps {
            next.total_steps = total_steps.max(0);
        }
        if let Some(final_summary) = patch.final_summary {
            next.final_summary = js_slice(&final_summary, 20_000);
        }
        if let Some(checkpoint) = patch.checkpoint.as_ref() {
            next.checkpoint_json = stringify_checkpoint(Some(checkpoint));
        }
        if let Some(error_message) = patch.error_message {
            next.error_message = error_message;
        }
        if let Some(finished_at) = patch.finished_at {
            next.finished_at = Some(finished_at);
        }
        next.updated_at = now;
        self.conn.execute(
            "UPDATE agent_runs
             SET status = ?1, model_used = ?2, execution_mode = ?3, current_step_index = ?4,
                 total_steps = ?5, final_summary = ?6, checkpoint_json = ?7, error_message = ?8,
                 updated_at = ?9, finished_at = ?10
             WHERE id = ?11",
            params![
                &next.status,
                &next.model_used,
                &next.execution_mode,
                next.current_step_index,
                next.total_steps,
                &next.final_summary,
                &next.checkpoint_json,
                &next.error_message,
                &next.updated_at,
                &next.finished_at,
                run_id,
            ],
        )?;
        Ok(Some(next))
    }

    /// `getAgentRun(runId, userId?)`.
    pub fn get_agent_run(
        &self,
        run_id: &str,
        user_id: Option<&str>,
    ) -> Result<Option<AgentRun>, StorageError> {
        match user_id {
            Some(user) => {
                let sql = format!(
                    "SELECT {AGENT_RUN_COLUMNS} FROM agent_runs WHERE id = ?1 AND user_id = ?2"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let mut rows = statement.query(params![run_id, user])?;
                Ok(rows.next()?.map(map_agent_run_row).transpose()?)
            }
            None => {
                let sql = format!("SELECT {AGENT_RUN_COLUMNS} FROM agent_runs WHERE id = ?1");
                let mut statement = self.conn.prepare_cached(&sql)?;
                let mut rows = statement.query(params![run_id])?;
                Ok(rows.next()?.map(map_agent_run_row).transpose()?)
            }
        }
    }

    /// `listAgentRuns({ user_id?, session_id?, limit? })`.
    pub fn list_agent_runs(
        &self,
        user_id: Option<&str>,
        session_id: Option<&str>,
        limit: Option<i64>,
    ) -> Result<Vec<AgentRun>, StorageError> {
        let limit = limit.unwrap_or(DEFAULT_RUNS_LIMIT).clamp(1, MAX_RUNS_LIMIT);
        let runs = match (user_id, session_id) {
            (Some(user), Some(session)) => {
                let sql = format!(
                    "SELECT {AGENT_RUN_COLUMNS} FROM agent_runs
                     WHERE user_id = ?1 AND session_id = ?2
                     ORDER BY started_at DESC LIMIT ?3"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![user, session, limit], map_agent_run_row)?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            }
            (Some(user), None) => {
                let sql = format!(
                    "SELECT {AGENT_RUN_COLUMNS} FROM agent_runs
                     WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT ?2"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![user, limit], map_agent_run_row)?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            }
            (None, Some(session)) => {
                let sql = format!(
                    "SELECT {AGENT_RUN_COLUMNS} FROM agent_runs
                     WHERE session_id = ?1 ORDER BY started_at DESC LIMIT ?2"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![session, limit], map_agent_run_row)?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            }
            (None, None) => {
                let sql = format!(
                    "SELECT {AGENT_RUN_COLUMNS} FROM agent_runs
                     ORDER BY updated_at DESC LIMIT ?1"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![limit], map_agent_run_row)?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            }
        };
        Ok(runs)
    }

    /// `recoverInterruptedAgentRuns`: `queued|running` viram `interrupted`.
    pub fn recover_interrupted_agent_runs(&self) -> Result<usize, StorageError> {
        let now = self.now_iso()?;
        let changed = self.conn.execute(
            "UPDATE agent_runs
             SET status = 'interrupted',
                 error_message = COALESCE(error_message,
                   'Execução interrompida durante reinicialização do servidor. Pronta para retomar do último checkpoint.'),
                 updated_at = ?1
             WHERE status IN ('queued', 'running')",
            params![now],
        )?;
        Ok(changed)
    }

    /// `countRecoverableAgentRuns(userId?)`: `interrupted|paused`.
    pub fn count_recoverable_agent_runs(&self, user_id: Option<&str>) -> Result<i64, StorageError> {
        match user_id {
            Some(user) => self.conn.query_row(
                "SELECT COUNT(*) FROM agent_runs WHERE user_id = ?1 AND status IN ('interrupted', 'paused')",
                params![user],
                |row| row.get(0),
            ),
            None => self.conn.query_row(
                "SELECT COUNT(*) FROM agent_runs WHERE status IN ('interrupted', 'paused')",
                [],
                |row| row.get(0),
            ),
        }
        .map_err(StorageError::from)
    }

    // ------------------------------------------------------- agent_run_steps

    /// `appendAgentRunStep`: insere o passo e atualiza os contadores do run.
    pub fn append_agent_run_step(
        &self,
        input: AppendRunStepInput,
    ) -> Result<AgentRunStep, StorageError> {
        let tx = crate::write_support::ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let status = non_empty_or(input.status.as_deref().unwrap_or("completed"), "completed");
        let id = input
            .id
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| generated_id("step_"));
        let step = AgentRunStep {
            id: js_slice(&id, 80),
            run_id: input.run_id,
            step_index: input.step_index.max(0),
            kind: input.kind,
            title: js_slice(&non_empty_or(&input.title, "Etapa"), 180),
            finished_at: match input.finished_at {
                Some(value) => Some(value),
                None if status == "running" => None,
                None => Some(now.clone()),
            },
            status,
            duration_ms: input.duration_ms.unwrap_or(0).max(0),
            input_summary: js_slice(input.input_summary.as_deref().unwrap_or(""), 2000),
            output_summary: js_slice(input.output_summary.as_deref().unwrap_or(""), 4000),
            checkpoint_payload_json: stringify_checkpoint(input.checkpoint_payload.as_ref()),
            started_at: now.clone(),
        };
        self.conn.execute(
            "INSERT INTO agent_run_steps (
                id, run_id, step_index, kind, title, status, duration_ms,
                input_summary, output_summary, checkpoint_payload_json, started_at, finished_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                &step.id,
                &step.run_id,
                step.step_index,
                &step.kind,
                &step.title,
                &step.status,
                step.duration_ms,
                &step.input_summary,
                &step.output_summary,
                &step.checkpoint_payload_json,
                &step.started_at,
                &step.finished_at,
            ],
        )?;
        self.conn.execute(
            "UPDATE agent_runs
             SET current_step_index = MAX(current_step_index, ?1),
                 total_steps = MAX(total_steps, ?2),
                 updated_at = ?3
             WHERE id = ?4",
            params![step.step_index, step.step_index + 1, now, &step.run_id],
        )?;
        tx.commit()?;
        Ok(step)
    }

    /// `updateAgentRunStep`: merge parcial sobre o passo existente.
    pub fn update_agent_run_step(
        &self,
        step_id: &str,
        patch: UpdateRunStepPatch,
    ) -> Result<(), StorageError> {
        let sql = format!("SELECT {AGENT_RUN_STEP_COLUMNS} FROM agent_run_steps WHERE id = ?1");
        let mut statement = self.conn.prepare_cached(&sql)?;
        let mut rows = statement.query(params![step_id])?;
        let Some(existing) = rows.next()?.map(map_agent_run_step_row).transpose()? else {
            return Ok(());
        };
        let status_was_patched = patch.status.is_some();
        let next_status = patch.status.unwrap_or_else(|| existing.status.clone());
        let now = self.now_iso()?;
        let finished_at = match patch.finished_at {
            Some(value) => Some(value),
            None if status_was_patched && next_status != "running" => Some(now),
            None => existing.finished_at.clone(),
        };
        self.conn.execute(
            "UPDATE agent_run_steps
             SET status = ?1, duration_ms = ?2, output_summary = ?3,
                 checkpoint_payload_json = ?4, finished_at = ?5
             WHERE id = ?6",
            params![
                &next_status,
                patch.duration_ms.unwrap_or(existing.duration_ms).max(0),
                patch
                    .output_summary
                    .map(|value| js_slice(&value, 4000))
                    .unwrap_or(existing.output_summary),
                patch
                    .checkpoint_payload
                    .as_ref()
                    .map(|value| stringify_checkpoint(Some(value)))
                    .unwrap_or(existing.checkpoint_payload_json),
                finished_at,
                step_id,
            ],
        )?;
        Ok(())
    }

    /// `listAgentRunSteps(runId)`: por `step_index`, depois `started_at`.
    pub fn list_agent_run_steps(&self, run_id: &str) -> Result<Vec<AgentRunStep>, StorageError> {
        let sql = format!(
            "SELECT {AGENT_RUN_STEP_COLUMNS} FROM agent_run_steps
             WHERE run_id = ?1 ORDER BY step_index ASC, started_at ASC"
        );
        let mut statement = self.conn.prepare_cached(&sql)?;
        let rows = statement.query_map(params![run_id], map_agent_run_step_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    // --------------------------------------------------------- run_artifacts

    /// `recordRunArtifact`: insere o artefato com defaults/cortes do Node.
    pub fn record_run_artifact(
        &self,
        input: RecordRunArtifactInput,
    ) -> Result<RunArtifact, StorageError> {
        let now = self.now_iso()?;
        let id = input
            .id
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| generated_id("art_"));
        let record = RunArtifact {
            id: js_slice(&id, 80),
            run_id: input.run_id,
            session_id: input.session_id,
            user_id: input.user_id,
            title: js_slice(&non_empty_or(&input.title, "Artefato"), 180),
            kind: js_slice(&non_empty_or(&input.kind, "markdown"), 40),
            mime_type: js_slice(&non_empty_or(&input.mime_type, "text/plain"), 100),
            storage_driver: js_slice(&non_empty_or(&input.storage_driver, "local"), 40),
            storage_key: js_slice(&input.storage_key, 300),
            size_bytes: input.size_bytes.max(0),
            sha256: js_slice(&input.sha256, 128),
            preview_text: js_slice(input.preview_text.as_deref().unwrap_or(""), 12_000),
            created_at: now,
        };
        self.conn.execute(
            "INSERT INTO run_artifacts (
                id, run_id, session_id, user_id, title, kind, mime_type,
                storage_driver, storage_key, size_bytes, sha256, preview_text, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                &record.id,
                &record.run_id,
                &record.session_id,
                &record.user_id,
                &record.title,
                &record.kind,
                &record.mime_type,
                &record.storage_driver,
                &record.storage_key,
                record.size_bytes,
                &record.sha256,
                &record.preview_text,
                &record.created_at,
            ],
        )?;
        Ok(record)
    }

    /// `listRunArtifacts(runId, userId?)`: mais recentes primeiro.
    pub fn list_run_artifacts(
        &self,
        run_id: &str,
        user_id: Option<&str>,
    ) -> Result<Vec<RunArtifact>, StorageError> {
        match user_id {
            Some(user) => {
                let sql = format!(
                    "SELECT {RUN_ARTIFACT_COLUMNS} FROM run_artifacts
                     WHERE run_id = ?1 AND user_id = ?2 ORDER BY created_at DESC"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![run_id, user], map_run_artifact_row)?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
            None => {
                let sql = format!(
                    "SELECT {RUN_ARTIFACT_COLUMNS} FROM run_artifacts
                     WHERE run_id = ?1 ORDER BY created_at DESC"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![run_id], map_run_artifact_row)?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
        }
    }

    // ------------------------------------------------------- sandbox_sessions

    /// `recordSandboxSession`: grava a sessão de comando do sandbox.
    pub fn record_sandbox_session(
        &self,
        input: RecordSandboxSessionInput,
    ) -> Result<SandboxSession, StorageError> {
        let now = self.now_iso()?;
        let id = input
            .id
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| generated_id("sbx_"));
        let record = SandboxSession {
            id: js_slice(&id, 80),
            user_id: js_slice(&non_empty_or(&input.user_id, "admin"), 80),
            run_id: input
                .run_id
                .filter(|value| !value.is_empty())
                .map(|value| js_slice(&value, 80)),
            driver: js_slice(&non_empty_or(&input.driver, "local_confined"), 40),
            command: js_slice(&input.command, 500),
            cwd: js_slice(&input.cwd, 300),
            status: input.status,
            exit_code: input.exit_code,
            stdout_excerpt: js_slice(&input.stdout_excerpt, 8000),
            stderr_excerpt: js_slice(&input.stderr_excerpt, 4000),
            duration_ms: input.duration_ms.max(0),
            created_at: now,
        };
        self.conn.execute(
            "INSERT INTO sandbox_sessions (
                id, user_id, run_id, driver, command, cwd, status, exit_code,
                stdout_excerpt, stderr_excerpt, duration_ms, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                &record.id,
                &record.user_id,
                &record.run_id,
                &record.driver,
                &record.command,
                &record.cwd,
                &record.status,
                &record.exit_code,
                &record.stdout_excerpt,
                &record.stderr_excerpt,
                record.duration_ms,
                &record.created_at,
            ],
        )?;
        Ok(record)
    }

    /// `listSandboxSessions(userId?, limit)`: mais recentes primeiro (1..100).
    pub fn list_sandbox_sessions(
        &self,
        user_id: Option<&str>,
        limit: Option<i64>,
    ) -> Result<Vec<SandboxSession>, StorageError> {
        let limit = limit
            .unwrap_or(DEFAULT_SANDBOX_LIMIT)
            .clamp(1, MAX_SANDBOX_LIMIT);
        match user_id {
            Some(user) => {
                let sql = format!(
                    "SELECT {SANDBOX_SESSION_COLUMNS} FROM sandbox_sessions
                     WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![user, limit], map_sandbox_session_row)?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
            None => {
                let sql = format!(
                    "SELECT {SANDBOX_SESSION_COLUMNS} FROM sandbox_sessions
                     ORDER BY created_at DESC LIMIT ?1"
                );
                let mut statement = self.conn.prepare_cached(&sql)?;
                let rows = statement.query_map(params![limit], map_sandbox_session_row)?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
        }
    }
}

fn map_agent_run_row(row: &Row<'_>) -> rusqlite::Result<AgentRun> {
    Ok(AgentRun {
        id: row.get(0)?,
        session_id: row.get(1)?,
        user_id: row.get(2)?,
        agent_role: row.get(3)?,
        agent_name: row.get(4)?,
        prompt: row.get(5)?,
        status: row.get(6)?,
        model_used: row.get(7)?,
        execution_mode: row.get(8)?,
        current_step_index: row.get(9)?,
        total_steps: row.get(10)?,
        final_summary: row.get(11)?,
        checkpoint_json: row.get(12)?,
        error_message: row.get(13)?,
        started_at: row.get(14)?,
        updated_at: row.get(15)?,
        finished_at: row.get(16)?,
    })
}

fn map_agent_run_step_row(row: &Row<'_>) -> rusqlite::Result<AgentRunStep> {
    Ok(AgentRunStep {
        id: row.get(0)?,
        run_id: row.get(1)?,
        step_index: row.get(2)?,
        kind: row.get(3)?,
        title: row.get(4)?,
        status: row.get(5)?,
        duration_ms: row.get(6)?,
        input_summary: row.get(7)?,
        output_summary: row.get(8)?,
        checkpoint_payload_json: row.get(9)?,
        started_at: row.get(10)?,
        finished_at: row.get(11)?,
    })
}

fn map_run_artifact_row(row: &Row<'_>) -> rusqlite::Result<RunArtifact> {
    Ok(RunArtifact {
        id: row.get(0)?,
        run_id: row.get(1)?,
        session_id: row.get(2)?,
        user_id: row.get(3)?,
        title: row.get(4)?,
        kind: row.get(5)?,
        mime_type: row.get(6)?,
        storage_driver: row.get(7)?,
        storage_key: row.get(8)?,
        size_bytes: row.get(9)?,
        sha256: row.get(10)?,
        preview_text: row.get(11)?,
        created_at: row.get(12)?,
    })
}

fn map_sandbox_session_row(row: &Row<'_>) -> rusqlite::Result<SandboxSession> {
    Ok(SandboxSession {
        id: row.get(0)?,
        user_id: row.get(1)?,
        run_id: row.get(2)?,
        driver: row.get(3)?,
        command: row.get(4)?,
        cwd: row.get(5)?,
        status: row.get(6)?,
        exit_code: row.get(7)?,
        stdout_excerpt: row.get(8)?,
        stderr_excerpt: row.get(9)?,
        duration_ms: row.get(10)?,
        created_at: row.get(11)?,
    })
}

/// `String(input || default)` dos campos de texto do repositório Node.
fn non_empty_or(value: &str, default: &str) -> String {
    if value.is_empty() {
        default.to_owned()
    } else {
        value.to_owned()
    }
}

/// `JSON.stringify(checkpoint || {})`.
fn stringify_checkpoint(checkpoint: Option<&Value>) -> String {
    match checkpoint {
        Some(value) if !value.is_null() => {
            serde_json::to_string(value).unwrap_or_else(|_| "{}".to_owned())
        }
        _ => "{}".to_owned(),
    }
}

/// `Date.now().toString(36)`.
fn base36(mut value: u64) -> String {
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

/// `crypto.randomBytes(3).toString('hex')` (6 dígitos hex).
fn random_hex6() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(seq.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let digest = hasher.finalize();
    format!("{:02x}{:02x}{:02x}", digest[0], digest[1], digest[2])
}

/// Ids do Node: `<prefixo><base36 ms>_<hex6>` (`run_`, `step_`, `art_`, `sbx_`).
fn generated_id(prefix: &str) -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    format!("{prefix}{}_{}", base36(millis), random_hex6())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SCHEMA: &str = "
        CREATE TABLE agent_runs (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'admin',
          agent_role TEXT NOT NULL DEFAULT 'calmon_master',
          agent_name TEXT NOT NULL DEFAULT 'calmon',
          prompt TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued',
          model_used TEXT NOT NULL DEFAULT '',
          execution_mode TEXT NOT NULL DEFAULT 'hybrid',
          current_step_index INTEGER NOT NULL DEFAULT 0,
          total_steps INTEGER NOT NULL DEFAULT 0,
          final_summary TEXT NOT NULL DEFAULT '',
          checkpoint_json TEXT NOT NULL DEFAULT '{}',
          error_message TEXT,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE agent_run_steps (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          step_index INTEGER NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          input_summary TEXT NOT NULL DEFAULT '',
          output_summary TEXT NOT NULL DEFAULT '',
          checkpoint_payload_json TEXT NOT NULL DEFAULT '{}',
          started_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE run_artifacts (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'admin',
          title TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'markdown',
          mime_type TEXT NOT NULL DEFAULT 'text/plain',
          storage_driver TEXT NOT NULL DEFAULT 'local',
          storage_key TEXT NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL DEFAULT '',
          preview_text TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE TABLE sandbox_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'admin',
          run_id TEXT,
          driver TEXT NOT NULL DEFAULT 'local_confined',
          command TEXT NOT NULL,
          cwd TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'completed',
          exit_code INTEGER,
          stdout_excerpt TEXT NOT NULL DEFAULT '',
          stderr_excerpt TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
    ";

    struct TestDb {
        repo: DurableRunsRepository,
        _dir: tempfile::TempDir,
    }

    fn repo() -> TestDb {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).expect("arquivo");
        let repo = DurableRunsRepository::writable(&path).expect("abrir");
        repo.connection().execute_batch(SCHEMA).expect("schema");
        TestDb { repo, _dir: dir }
    }

    fn start_input() -> CreateAgentRunInput {
        CreateAgentRunInput {
            session_id: "sess_1".to_owned(),
            user_id: "ana".to_owned(),
            agent_role: "maestro".to_owned(),
            agent_name: "Maestro".to_owned(),
            prompt: "olá".to_owned(),
            status: Some("running".to_owned()),
            checkpoint: Some(json!({ "stage": "started" })),
            ..CreateAgentRunInput::default()
        }
    }

    #[test]
    fn cria_e_le_run_com_defaults_e_cortes() {
        let db = repo();
        let repo = &db.repo;
        let run = repo.create_agent_run(start_input()).expect("criar");
        assert!(run.id.starts_with("run_"));
        let parts: Vec<&str> = run.id.trim_start_matches("run_").split('_').collect();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[1].len(), 6);
        assert_eq!(run.status, "running");
        assert_eq!(run.execution_mode, "hybrid");
        assert_eq!(run.checkpoint_json, "{\"stage\":\"started\"}");
        assert_eq!(run.finished_at, None);
        assert_eq!(run.current_step_index, 0);

        let fetched = repo
            .get_agent_run(&run.id, Some("ana"))
            .expect("ler")
            .expect("existe");
        assert_eq!(fetched, run);
        assert!(repo
            .get_agent_run(&run.id, Some("outro"))
            .expect("ler")
            .is_none());

        let defaults = repo
            .create_agent_run(CreateAgentRunInput {
                prompt: "sem campos".to_owned(),
                ..CreateAgentRunInput::default()
            })
            .expect("criar default");
        assert_eq!(defaults.session_id, "default");
        assert_eq!(defaults.user_id, "admin");
        assert_eq!(defaults.agent_role, "calmon_master");
        assert_eq!(defaults.agent_name, "Calmon IA");
        assert_eq!(defaults.status, "queued");
        assert_eq!(defaults.checkpoint_json, "{}");
    }

    #[test]
    fn atualiza_run_com_merge_parcial_e_lista_por_dono() {
        let db = repo();
        let repo = &db.repo;
        let first = repo.create_agent_run(start_input()).expect("run 1");
        let mut other_input = start_input();
        other_input.user_id = "bia".to_owned();
        other_input.session_id = "sess_2".to_owned();
        let second = repo.create_agent_run(other_input).expect("run 2");

        let updated = repo
            .update_agent_run(
                &first.id,
                UpdateAgentRunPatch {
                    status: Some("completed".to_owned()),
                    final_summary: Some("Resumo".to_owned()),
                    checkpoint: Some(json!({ "done": true })),
                    finished_at: Some("2026-01-01T00:00:00.000Z".to_owned()),
                    ..UpdateAgentRunPatch::default()
                },
            )
            .expect("update")
            .expect("existe");
        assert_eq!(updated.status, "completed");
        assert_eq!(updated.final_summary, "Resumo");
        assert_eq!(updated.checkpoint_json, "{\"done\":true}");
        assert_eq!(updated.model_used, "");
        assert_eq!(
            updated.finished_at.as_deref(),
            Some("2026-01-01T00:00:00.000Z")
        );

        let only_ana = repo
            .list_agent_runs(Some("ana"), Some("sess_1"), None)
            .expect("listar");
        assert_eq!(only_ana.len(), 1);
        assert_eq!(only_ana[0].id, first.id);
        let by_user = repo
            .list_agent_runs(Some("bia"), None, None)
            .expect("listar");
        assert_eq!(by_user.len(), 1);
        assert_eq!(by_user[0].id, second.id);
        assert!(repo
            .update_agent_run("run_inexistente", UpdateAgentRunPatch::default())
            .expect("update")
            .is_none());
    }

    #[test]
    fn recupera_interrompidos_e_conta_recuperaveis() {
        let db = repo();
        let repo = &db.repo;
        let running = repo.create_agent_run(start_input()).expect("running");
        let mut paused_input = start_input();
        paused_input.status = Some("paused".to_owned());
        let paused = repo.create_agent_run(paused_input).expect("paused");

        assert_eq!(
            repo.count_recoverable_agent_runs(Some("ana"))
                .expect("contar"),
            1
        );
        let changed = repo.recover_interrupted_agent_runs().expect("recuperar");
        assert_eq!(changed, 1);
        let recovered = repo
            .get_agent_run(&running.id, None)
            .expect("ler")
            .expect("existe");
        assert_eq!(recovered.status, "interrupted");
        assert!(recovered
            .error_message
            .as_deref()
            .is_some_and(|message| message.contains("reinicialização")));
        assert_eq!(
            repo.count_recoverable_agent_runs(Some("ana"))
                .expect("contar"),
            2
        );
        let paused_now = repo
            .get_agent_run(&paused.id, None)
            .expect("ler")
            .expect("existe");
        assert_eq!(paused_now.status, "paused");
    }

    #[test]
    fn passos_atualizam_contadores_e_respeitam_ordem_e_running() {
        let db = repo();
        let repo = &db.repo;
        let run = repo.create_agent_run(start_input()).expect("run");

        let plan = repo
            .append_agent_run_step(AppendRunStepInput {
                id: None,
                run_id: run.id.clone(),
                step_index: 0,
                kind: "plan".to_owned(),
                title: "Plano".to_owned(),
                status: Some("completed".to_owned()),
                duration_ms: Some(12),
                input_summary: Some("pedido".to_owned()),
                output_summary: Some("plano feito".to_owned()),
                checkpoint_payload: Some(json!({ "n": 1 })),
                finished_at: None,
            })
            .expect("passo");
        assert!(plan.id.starts_with("step_"));
        assert!(plan.finished_at.is_some());
        assert_eq!(plan.duration_ms, 12);

        let running = repo
            .append_agent_run_step(AppendRunStepInput {
                id: Some("step_fixo".to_owned()),
                run_id: run.id.clone(),
                step_index: 2,
                kind: "model".to_owned(),
                title: "Modelo".to_owned(),
                status: Some("running".to_owned()),
                duration_ms: None,
                input_summary: None,
                output_summary: None,
                checkpoint_payload: None,
                finished_at: None,
            })
            .expect("passo running");
        assert_eq!(running.id, "step_fixo");
        assert_eq!(running.finished_at, None);

        let after = repo
            .get_agent_run(&run.id, None)
            .expect("ler")
            .expect("existe");
        assert_eq!(after.current_step_index, 2);
        assert_eq!(after.total_steps, 3);

        repo.update_agent_run_step(
            "step_fixo",
            UpdateRunStepPatch {
                status: Some("completed".to_owned()),
                duration_ms: Some(-5),
                output_summary: Some("ok".to_owned()),
                ..UpdateRunStepPatch::default()
            },
        )
        .expect("update passo");
        let steps = repo.list_agent_run_steps(&run.id).expect("listar");
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].step_index, 0);
        assert_eq!(steps[1].id, "step_fixo");
        assert_eq!(steps[1].status, "completed");
        assert_eq!(steps[1].duration_ms, 0);
        assert!(steps[1].finished_at.is_some());
    }

    #[test]
    fn artefatos_e_sessoes_de_sandbox() {
        let db = repo();
        let repo = &db.repo;
        let run = repo.create_agent_run(start_input()).expect("run");
        let artifact = repo
            .record_run_artifact(RecordRunArtifactInput {
                id: None,
                run_id: run.id.clone(),
                session_id: run.session_id.clone(),
                user_id: "ana".to_owned(),
                title: "Relatório".to_owned(),
                kind: "markdown".to_owned(),
                mime_type: "text/markdown".to_owned(),
                storage_driver: "local_confined".to_owned(),
                storage_key: "ana/run/chave.md".to_owned(),
                size_bytes: 42,
                sha256: "abc".to_owned(),
                preview_text: Some("# Título".to_owned()),
            })
            .expect("artefato");
        assert!(artifact.id.starts_with("art_"));
        assert_eq!(artifact.size_bytes, 42);
        let listed = repo
            .list_run_artifacts(&run.id, Some("ana"))
            .expect("listar");
        assert_eq!(listed.len(), 1);
        assert!(repo
            .list_run_artifacts(&run.id, Some("bia"))
            .expect("listar")
            .is_empty());

        let session = repo
            .record_sandbox_session(RecordSandboxSessionInput {
                id: None,
                user_id: "ana".to_owned(),
                run_id: Some(run.id.clone()),
                driver: "local_confined".to_owned(),
                command: "echo oi".to_owned(),
                cwd: "".to_owned(),
                status: "completed".to_owned(),
                exit_code: Some(0),
                stdout_excerpt: "oi".to_owned(),
                stderr_excerpt: "".to_owned(),
                duration_ms: 3,
            })
            .expect("sandbox");
        assert!(session.id.starts_with("sbx_"));
        assert_eq!(session.exit_code, Some(0));
        let sessions = repo
            .list_sandbox_sessions(Some("ana"), None)
            .expect("listar");
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].id, session.id);
    }

    #[test]
    fn read_only_recusa_escrita() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).expect("arquivo");
        {
            let writer = DurableRunsRepository::writable(&path).expect("abrir");
            writer.connection().execute_batch(SCHEMA).expect("schema");
        }
        let reader = DurableRunsRepository::read_only(&path).expect("read only");
        assert!(reader.create_agent_run(start_input()).is_err());
        assert!(reader
            .list_agent_runs(None, None, None)
            .expect("listar")
            .is_empty());
    }
}
