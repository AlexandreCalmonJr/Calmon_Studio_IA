//! Repositório de escrita do domínio `workflows` (Fase 5, Lote F).
//!
//! Espelha as escritas de CRUD de `server/routes/workflowsRouter.ts`:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`WorkflowsRepository::create_workflow`] | `POST /workflows` |
//! | [`WorkflowsRepository::generate_workflow`] | `POST /workflows/generate` |
//! | [`WorkflowsRepository::update_workflow`] | `PUT /workflows/:id` |
//! | [`WorkflowsRepository::delete_workflow`] | `DELETE /workflows/:id` |
//!
//! `POST /workflows/:id/run` e `POST /office/roundtable` são executados em
//! `calmon-api`; este repositório cuida do snapshot e do espelho.
//!
//! ## O que é persistido (mesmo `persistWorkflows` do Node)
//!
//! 1. `app_state_snapshots['saved_workflows']` = JSON completo de
//!    `serverState.savedWorkflows`;
//! 2. `app_state_snapshots['workflow_runs']` = execuções cortadas em 60;
//! 3. espelho `workflows` (upsert-only) de CADA fluxo do snapshot, com
//!    `nodes_json` de `nodes`, `edges_json` de `edges` (a rota grava
//!    `connections`, então normalmente `[]`) e `updated_at` do fluxo.
//!
//! O `syncWorkspaceSnapshot` do Node ainda re-sincroniza `agents`, `skills` e
//! `knowledge_documents` dentro do mesmo `persistWorkflows`. Essa parte fica no
//! Node: o Axum não possui esse estado e reescrevê-lo com dados velhos seria
//! pior. É um no-op quando a memória do Node foi hidratada do próprio banco
//! (`hydrateStateFromSqlite`), que é o invariante de operação.
//!
//! Toda operação roda em `BEGIN IMMEDIATE` (ADR-008), lê o snapshot, aplica a
//! mutação e grava snapshot + espelho na mesma transação. O runtime de
//! produção só abre a conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa `test-writable` sobre CÓPIAS do banco.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Namespace de `serverState.savedWorkflows` em `app_state_snapshots`.
pub const SAVED_WORKFLOWS_NAMESPACE: &str = "saved_workflows";
/// Namespace de `serverState.workflowRuns` em `app_state_snapshots`.
pub const WORKFLOW_RUNS_NAMESPACE: &str = "workflow_runs";
/// `persistWorkflows` grava `workflowRuns.slice(0, 60)`.
pub const MAX_PERSISTED_RUNS: usize = 60;

/// `maintenanceRepo.ts:31-38` (mesmo upsert de `saveStateNamespace`).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";

/// `maintenanceRepo.ts:44-47` (`loadStateNamespace`).
pub const LOAD_STATE_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";

/// Upsert de `brainTransferRepo.ts:142-154` (`syncWorkspaceSnapshot`).
pub const UPSERT_WORKFLOW_SQL: &str = "INSERT INTO workflows \
     (id, title, description, schedule_cron, schedule_enabled, nodes_json, edges_json, updated_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) \
     ON CONFLICT(id) DO UPDATE SET \
     title = excluded.title, description = excluded.description, \
     schedule_cron = excluded.schedule_cron, schedule_enabled = excluded.schedule_enabled, \
     nodes_json = excluded.nodes_json, edges_json = excluded.edges_json, \
     updated_at = excluded.updated_at";

/// Erro das operações do domínio: validação da rota (400), fluxo ausente
/// (404) ou falha do SQLite (500).
#[derive(Debug)]
pub enum WorkflowError {
    /// Mesma mensagem `{detail}` que o Express devolve com 400.
    Validation(String),
    /// Mesma mensagem `{detail}` do 404 do Express.
    NotFound(String),
    /// Falha do SQLite/serialização.
    Storage(StorageError),
}

impl From<StorageError> for WorkflowError {
    fn from(value: StorageError) -> Self {
        Self::Storage(value)
    }
}

impl From<rusqlite::Error> for WorkflowError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Storage(StorageError::Rusqlite(value))
    }
}

impl std::fmt::Display for WorkflowError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Validation(detail) | Self::NotFound(detail) => formatter.write_str(detail),
            Self::Storage(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for WorkflowError {}

/// Repositório do domínio `workflows` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct WorkflowsRepository {
    conn: Connection,
}

impl WorkflowsRepository {
    /// Abre em modo READ-ONLY (leitura sem escrita no SQLite).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita: teste/equivalência (`test-writable`) ou runtime com
    /// lease (`writer`). Mesmos PRAGMAs do escritor Node.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    /// Conexão subjacente (o chamador decide se é read-only ou de teste).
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

    /// Id opaco `<prefixo>_<hex>`; `wf_` + 10 hex é o formato do Node
    /// (`crypto.randomBytes(5).toString('hex')`).
    pub fn generate_id(&self, prefix: &str, hex_chars: usize) -> Result<String, StorageError> {
        let bytes = ((hex_chars + 1) / 2) as i64;
        let suffix: String = self.conn.query_row(
            "SELECT substr(lower(hex(randomblob(?1))), 1, ?2)",
            params![bytes, hex_chars as i64],
            |row| row.get(0),
        )?;
        Ok(format!("{prefix}_{suffix}"))
    }

    // ---------------------------------------------------------------- leitura

    /// `saved_workflows` como array (snapshot ausente/inválido → vazio, o
    /// mesmo que o `hydrateStateFromSqlite` faz ao ignorar payload não-array).
    pub fn load_workflows(&self) -> Result<Vec<Value>, StorageError> {
        self.load_namespace(SAVED_WORKFLOWS_NAMESPACE)
    }

    /// `workflow_runs` como array (mesma regra acima).
    pub fn load_runs(&self) -> Result<Vec<Value>, StorageError> {
        self.load_namespace(WORKFLOW_RUNS_NAMESPACE)
    }

    /// Grava somente o snapshot `saved_workflows` (sem espelho nem execuções).
    pub fn save_workflows_snapshot(
        &self,
        workflows: &[Value],
        now: &str,
    ) -> Result<(), StorageError> {
        self.save_namespace(
            SAVED_WORKFLOWS_NAMESPACE,
            &Value::Array(workflows.to_vec()),
            now,
        )
    }

    /// Grava os snapshots `saved_workflows` e `workflow_runs` numa única
    /// transação (execuções cortadas em [`MAX_PERSISTED_RUNS`]), sem espelho.
    pub fn save_state_snapshots(
        &self,
        workflows: &[Value],
        runs: &[Value],
        now: &str,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.save_namespace(
            SAVED_WORKFLOWS_NAMESPACE,
            &Value::Array(workflows.to_vec()),
            now,
        )?;
        let trimmed: Vec<Value> = runs.iter().take(MAX_PERSISTED_RUNS).cloned().collect();
        self.save_namespace(WORKFLOW_RUNS_NAMESPACE, &Value::Array(trimmed), now)?;
        tx.commit()?;
        Ok(())
    }

    fn load_namespace(&self, namespace: &str) -> Result<Vec<Value>, StorageError> {
        let raw: Option<String> = self
            .conn
            .query_row(LOAD_STATE_SQL, [namespace], |row| row.get(0))
            .optional()?;
        let Some(raw) = raw else {
            return Ok(Vec::new());
        };
        if raw.is_empty() {
            return Ok(Vec::new());
        }
        Ok(match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Array(items)) => items,
            // `safeJsonParse` devolve null e o hydrate ignora.
            _ => Vec::new(),
        })
    }

    // ---------------------------------------------------------------- escrita

    /// `POST /workflows`: valida o cron, monta o fluxo com os defaults da rota,
    /// insere no início do snapshot e persiste (201 no Axum).
    pub fn create_workflow(
        &self,
        body: &Value,
        now: &str,
        id: Option<&str>,
    ) -> Result<Value, WorkflowError> {
        let body = normalize_body(body);
        let title = body_string_or(&body, "title", "Novo Fluxo")
            .trim()
            .to_owned();
        let cron = body_string_or(&body, "schedule_cron", "0 8 * * *")
            .trim()
            .to_owned();
        let schedule_enabled = body.get("schedule_enabled").unwrap_or(&Value::Null);
        if js_truthy(schedule_enabled) && !validate_cron_schedule(&cron) {
            return Err(WorkflowError::Validation(
                "Expressão Cron inválida. Use 5 campos (ex.: 0 8 * * *).".to_owned(),
            ));
        }
        let draft = json_object(vec![
            ("title", Value::String(title)),
            (
                "description",
                Value::String(body_string_or(&body, "description", "")),
            ),
            ("schedule_cron", Value::String(cron.clone())),
            (
                "schedule_label",
                Value::String(body_string_or(
                    &body,
                    "schedule_label",
                    &format!("Cron {cron}"),
                )),
            ),
            ("schedule_enabled", Value::Bool(js_truthy(schedule_enabled))),
            ("nodes", array_or_empty(&body, "nodes")),
            ("connections", array_or_empty(&body, "connections")),
        ]);
        let created = self.build_created(draft, now, id)?;
        self.insert_created(created, now)
    }

    /// `POST /workflows/generate`: porta determinística de
    /// `parseWorkflowPromptToGraph` (sem IA), insere e persiste (201).
    pub fn generate_workflow(
        &self,
        body: &Value,
        now: &str,
        id: Option<&str>,
    ) -> Result<Value, WorkflowError> {
        let body = normalize_body(body);
        let prompt = body_string_or(&body, "prompt", "").trim().to_owned();
        if prompt.is_empty() {
            return Err(WorkflowError::Validation(
                "Descreva em português o fluxo que o Flow Architect deve montar.".to_owned(),
            ));
        }
        let draft = parse_workflow_prompt_to_graph(&prompt);
        let created = self.build_created(draft, now, id)?;
        self.insert_created(created, now)
    }

    /// `PUT /workflows/:id`: aplica só os campos do tipo esperado, valida o
    /// cron quando `schedule_enabled`, toca `updated_at` e persiste.
    pub fn update_workflow(
        &self,
        id: &str,
        body: &Value,
        now: &str,
    ) -> Result<Value, WorkflowError> {
        let body = normalize_body(body);
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut workflows = self.load_workflows()?;
        let runs = self.load_runs()?;

        let Some(index) = workflows.iter().position(
            |workflow| matches!(workflow.get("id"), Some(Value::String(value)) if value == id),
        ) else {
            return Err(WorkflowError::NotFound("Fluxo não encontrado.".to_owned()));
        };

        let Some(object) = workflows[index].as_object_mut() else {
            return Err(WorkflowError::NotFound("Fluxo não encontrado.".to_owned()));
        };

        if let Some(Value::String(cron)) = body.get("schedule_cron") {
            if js_truthy(body.get("schedule_enabled").unwrap_or(&Value::Null))
                && !validate_cron_schedule(cron)
            {
                return Err(WorkflowError::Validation(
                    "Expressão Cron inválida (ex.: 0 8 * * *).".to_owned(),
                ));
            }
            object.insert(
                "schedule_cron".to_owned(),
                Value::String(cron.trim().to_owned()),
            );
        }
        if let Some(Value::String(title)) = body.get("title") {
            let trimmed = title.trim();
            if !trimmed.is_empty() {
                object.insert("title".to_owned(), Value::String(trimmed.to_owned()));
            }
        }
        for key in ["description", "schedule_label"] {
            if let Some(Value::String(value)) = body.get(key) {
                object.insert(key.to_owned(), Value::String(value.clone()));
            }
        }
        if let Some(Value::Bool(enabled)) = body.get("schedule_enabled") {
            object.insert("schedule_enabled".to_owned(), Value::Bool(*enabled));
        }
        for key in ["nodes", "connections"] {
            if let Some(Value::Array(items)) = body.get(key) {
                object.insert(key.to_owned(), Value::Array(items.clone()));
            }
        }
        object.insert("updated_at".to_owned(), Value::String(now.to_owned()));

        let updated = workflows[index].clone();
        self.persist_state(&workflows, &runs, now)?;
        tx.commit()?;
        Ok(updated)
    }

    /// `DELETE /workflows/:id`: sempre 200 no Express, mesmo inexistente.
    pub fn delete_workflow(&self, id: &str, now: &str) -> Result<(), WorkflowError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut workflows = self.load_workflows()?;
        let runs = self.load_runs()?;
        workflows.retain(
            |workflow| !matches!(workflow.get("id"), Some(Value::String(value)) if value == id),
        );
        self.persist_state(&workflows, &runs, now)?;
        tx.commit()?;
        Ok(())
    }

    /// Fim de `executeSavedWorkflow` (`server/workflows/workflowRunner.ts`):
    /// grava o run recém-executado e a memória criada no Segundo Cérebro.
    ///
    /// É o mesmo efeito do `persistWorkflowState` do runner mais os
    /// `persistStateNamespace(store, 'brain_memories', ...)` dos nós de memória:
    ///
    /// 1. o fluxo do snapshot recebe `last_run_at`/`updated_at` do `finished_at`
    ///    do run e `last_run_status` do `status` (o runner atribui exatamente
    ///    esses valores antes de montar o registro);
    /// 2. o run entra no início de `workflow_runs` (corte 60) e o espelho
    ///    `workflows` é atualizado como em [`Self::persist_state`];
    /// 3. as memórias novas são prefixadas em `brain_memories` (corte 300).
    ///
    /// Tudo em uma transação `BEGIN IMMEDIATE`. Fluxo removido do snapshot entre
    /// a execução e a gravação não volta: só o run é registrado, como no Node
    /// (o objeto em memória é mutado, mas o array persistido não o contém).
    pub fn persist_run(
        &self,
        workflow_id: &str,
        run: &Value,
        memories: &[Value],
        now: &str,
    ) -> Result<(), WorkflowError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut workflows = self.load_workflows()?;
        let mut runs = self.load_runs()?;

        let finished_at = run
            .get("finished_at")
            .and_then(Value::as_str)
            .unwrap_or(now);
        let status = run
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("success");
        if let Some(target) = workflows
            .iter_mut()
            .find(|workflow| matches!(workflow.get("id"), Some(Value::String(value)) if value == workflow_id))
        {
            if let Some(object) = target.as_object_mut() {
                object.insert(
                    "last_run_at".to_owned(),
                    Value::String(finished_at.to_owned()),
                );
                object.insert(
                    "last_run_status".to_owned(),
                    Value::String(status.to_owned()),
                );
                object.insert("updated_at".to_owned(), Value::String(finished_at.to_owned()));
            }
        }

        runs.insert(0, run.clone());
        self.persist_state(&workflows, &runs, now)?;

        if !memories.is_empty() {
            let mut brain = self.load_namespace(crate::BRAIN_MEMORIES_NAMESPACE)?;
            for memory in memories {
                brain.insert(0, memory.clone());
            }
            brain.truncate(300);
            self.save_namespace(crate::BRAIN_MEMORIES_NAMESPACE, &Value::Array(brain), now)?;
        }

        tx.commit()?;
        Ok(())
    }

    fn build_created(
        &self,
        draft: Value,
        now: &str,
        id: Option<&str>,
    ) -> Result<Value, WorkflowError> {
        let id = match id {
            Some(id) if !id.is_empty() => id.to_owned(),
            _ => self.generate_id("wf", 10)?,
        };
        let mut map = Map::new();
        map.insert("id".to_owned(), Value::String(id));
        if let Value::Object(fields) = draft {
            for (key, value) in fields {
                map.insert(key, value);
            }
        }
        map.insert("last_run_at".to_owned(), Value::Null);
        map.insert(
            "last_run_status".to_owned(),
            Value::String("idle".to_owned()),
        );
        map.insert("created_at".to_owned(), Value::String(now.to_owned()));
        map.insert("updated_at".to_owned(), Value::String(now.to_owned()));
        Ok(Value::Object(map))
    }

    fn insert_created(&self, created: Value, now: &str) -> Result<Value, WorkflowError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut workflows = self.load_workflows()?;
        let runs = self.load_runs()?;
        workflows.insert(0, created.clone());
        self.persist_state(&workflows, &runs, now)?;
        tx.commit()?;
        Ok(created)
    }

    /// `persistWorkflows` (parte do domínio): snapshot completo, execuções em
    /// 60 e espelho `workflows` upsert-only de todos os fluxos.
    fn persist_state(
        &self,
        workflows: &[Value],
        runs: &[Value],
        now: &str,
    ) -> Result<(), StorageError> {
        self.save_namespace(
            SAVED_WORKFLOWS_NAMESPACE,
            &Value::Array(workflows.to_vec()),
            now,
        )?;
        let trimmed: Vec<Value> = runs.iter().take(MAX_PERSISTED_RUNS).cloned().collect();
        self.save_namespace(WORKFLOW_RUNS_NAMESPACE, &Value::Array(trimmed), now)?;
        for workflow in workflows {
            self.upsert_workflow_mirror(workflow, now)?;
        }
        Ok(())
    }

    fn save_namespace(
        &self,
        namespace: &str,
        payload: &Value,
        now: &str,
    ) -> Result<(), StorageError> {
        let raw = serde_json::to_string(payload)?;
        self.conn
            .prepare_cached(SAVE_STATE_SQL)?
            .execute(params![namespace, raw, now])?;
        Ok(())
    }

    fn upsert_workflow_mirror(&self, workflow: &Value, now: &str) -> Result<(), StorageError> {
        let Some(object) = workflow.as_object() else {
            return Ok(());
        };
        let Some(id) = object.get("id").filter(|value| js_truthy(value)) else {
            return Ok(());
        };
        let title = string_or(object.get("title"), "Fluxo");
        let description = string_or(object.get("description"), "");
        let schedule_cron = object
            .get("schedule_cron")
            .filter(|value| js_truthy(value))
            .map(js_string);
        let schedule_enabled = object
            .get("schedule_enabled")
            .map(|value| if js_truthy(value) { 1_i64 } else { 0_i64 })
            .unwrap_or(0);
        let nodes_json = mirror_json(object.get("nodes"))?;
        let edges_json = mirror_json(object.get("edges"))?;
        let updated_at = match object.get("updated_at") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => now.to_owned(),
        };
        self.conn
            .prepare_cached(UPSERT_WORKFLOW_SQL)?
            .execute(params![
                js_string(id),
                title,
                description,
                schedule_cron,
                schedule_enabled,
                nodes_json,
                edges_json,
                updated_at
            ])?;
        Ok(())
    }
}

/// `JSON.stringify(Array.isArray(value) ? value : [])`.
fn mirror_json(value: Option<&Value>) -> Result<String, StorageError> {
    let array = match value {
        Some(Value::Array(items)) => Value::Array(items.clone()),
        _ => Value::Array(Vec::new()),
    };
    Ok(serde_json::to_string(&array)?)
}

fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

// ---------------------------------------------------------------------------
// Helpers de semântica JavaScript compartilhados pelo parser e pela rota.
// ---------------------------------------------------------------------------

fn normalize_body(body: &Value) -> Value {
    let mut body = body.clone();
    normalize_js_numbers(&mut body);
    body
}

/// `JSON.parse` do Node entrega `1.0` como `1`; o serde preserva `1.0`.
/// Normaliza floats integrais para inteiros para o `payload_json` bater.
pub fn normalize_js_numbers(value: &mut Value) {
    match value {
        Value::Number(number) => {
            if let Some(float) = number.as_f64() {
                if float.is_finite() && float.fract() == 0.0 && float.abs() < 9.0e15 {
                    *number = serde_json::Number::from(float as i64);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(normalize_js_numbers),
        Value::Object(fields) => fields.values_mut().for_each(normalize_js_numbers),
        _ => {}
    }
}

fn json_object(entries: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (key, value) in entries {
        map.insert(key.to_owned(), value);
    }
    Value::Object(map)
}

fn array_or_empty(body: &Value, key: &str) -> Value {
    match body.get(key) {
        Some(Value::Array(items)) => Value::Array(items.clone()),
        _ => Value::Array(Vec::new()),
    }
}

/// `String(value || fallback)` da rota.
fn body_string_or(body: &Value, key: &str, fallback: &str) -> String {
    string_or(body.get(key), fallback)
}

pub fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(boolean) => *boolean,
        Value::Number(number) => number.as_f64().map(|v| v != 0.0).unwrap_or(true),
        Value::String(string) => !string.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `String(value)` para os tipos que chegam em JSON.
pub fn js_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Bool(boolean) => boolean.to_string(),
        Value::Number(number) => number.to_string(),
        Value::String(string) => string.clone(),
        Value::Array(items) => items.iter().map(js_string).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// `String.prototype.slice` por unidades UTF-16 (mesma semântica do Node).
///
/// Um par substituto cortado ao meio é descartado inteiro: o Rust não
/// representa o high surrogate isolado que o JS manteria.
pub fn js_slice(text: &str, max_units: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for character in text.chars() {
        let length = character.len_utf16();
        if units + length > max_units {
            break;
        }
        units += length;
        out.push(character);
    }
    out
}

/// `String.prototype.length` (unidades UTF-16).
pub fn js_len(text: &str) -> usize {
    text.encode_utf16().count()
}

// ---------------------------------------------------------------------------
// Porte fiel de multiOrchestrator.ts (parte determinística do Flow Architect).
// ---------------------------------------------------------------------------

/// `normalizeToken`: lowercase → NFD → remove marcas → trim.
pub fn normalize_token(value: &str) -> String {
    let lowered = value.to_lowercase();
    let folded = fold_diacritics(&lowered);
    folded.trim().to_owned()
}

/// `text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')`.
///
/// A remoção de marcas combinantes é aproximada por uma tabela de letras
/// latinas decomponíveis (mesma técnica do domínio notebooks no Axum, o
/// `unicode-normalization` não faz parte do workspace offline).
pub(crate) fn fold_diacritics(text: &str) -> String {
    text.chars()
        .filter(|character| !('\u{0300}'..='\u{036f}').contains(character))
        .map(|character| match character {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
            'ď' => 'd',
            'é' | 'è' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' => 'h',
            'í' | 'ì' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' => 's',
            'ţ' | 'ť' => 't',
            'ú' | 'ù' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            other => other,
        })
        .collect()
}

/// `validateCronSchedule` (multiOrchestrator.ts:256-260).
pub fn validate_cron_schedule(expr: &str) -> bool {
    let parts: Vec<&str> = expr.trim().split_whitespace().collect();
    parts.len() == 5 && parts.iter().all(|part| valid_cron_part(part))
}

/// `^(\*|\d+(-\d+)?(,\d+(-\d+)?)*)(\/\d+)?$`.
fn valid_cron_part(part: &str) -> bool {
    let (base, step) = match part.split_once('/') {
        Some((base, step)) => (base, Some(step)),
        None => (part, None),
    };
    if let Some(step) = step {
        if !is_digits(step) {
            return false;
        }
    }
    if base == "*" {
        return true;
    }
    if base.is_empty() {
        return false;
    }
    base.split(',').all(|item| match item.split_once('-') {
        Some((from, to)) => is_digits(from) && is_digits(to),
        None => is_digits(item),
    })
}

fn is_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_word_char(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_'
}

/// Ocorrência de `needle` com `\b` dos dois lados (mesmo `\w` ASCII do JS).
fn contains_word(text: &str, needle: &str) -> bool {
    let mut start = 0;
    while let Some(position) = text[start..].find(needle) {
        let absolute = start + position;
        let before_ok =
            absolute == 0 || !is_word_char(text[..absolute].chars().next_back().unwrap_or(' '));
        let after_index = absolute + needle.len();
        let after_ok = after_index == text.len()
            || !is_word_char(text[after_index..].chars().next().unwrap_or(' '));
        if before_ok && after_ok {
            return true;
        }
        start = absolute + 1;
    }
    false
}

/// `\b(alternativa|...)\b` do JS.
fn contains_word_any(text: &str, alternatives: &[&str]) -> bool {
    alternatives
        .iter()
        .any(|alternative| contains_word(text, alternative))
}

/// `detectDeliverableKind` (multiOrchestrator.ts:65-77).
pub fn detect_deliverable_kind(prompt: &str) -> Option<&'static str> {
    let norm = normalize_token(prompt);
    if contains_word_any(
        &norm,
        &[
            "pptx",
            "powerpoint",
            "apresentacao",
            "slide",
            "slides",
            "deck",
        ],
    ) {
        return Some("pptx");
    }
    if contains_word_any(
        &norm,
        &[
            "pdf",
            "relatorio",
            "documento",
            "apostila",
            "resumo executivo",
        ],
    ) {
        return Some("pdf");
    }
    if contains_word_any(
        &norm,
        &[
            "png",
            "imagem",
            "ilustracao",
            "poster",
            "banner",
            "capa visual",
            "arte visual",
        ],
    ) {
        return Some("png");
    }
    None
}

/// Primeiro casamento de `/(?:as|às|at)\s*(\d{1,2})(?:h|:(\d{2}))?/`.
fn find_hour_match(norm: &str) -> Option<(u32, Option<u32>)> {
    let mut index = 0;
    while index < norm.len() {
        let rest = &norm[index..];
        let keyword_len = if rest.starts_with("as") || rest.starts_with("at") {
            Some(2)
        } else if rest.starts_with("às") {
            Some("às".len())
        } else {
            None
        };
        if let Some(keyword_len) = keyword_len {
            let mut position = index + keyword_len;
            while let Some(character) = norm[position..].chars().next() {
                if character.is_whitespace() {
                    position += character.len_utf8();
                } else {
                    break;
                }
            }
            let digits: String = norm[position..]
                .chars()
                .take_while(|character| character.is_ascii_digit())
                .take(2)
                .collect();
            if !digits.is_empty() {
                let hour: u32 = digits.parse().unwrap_or(0);
                let tail = &norm[position + digits.len()..];
                let mut minute = None;
                if tail.starts_with(':') {
                    let minute_digits: String = tail[1..]
                        .chars()
                        .take_while(|character| character.is_ascii_digit())
                        .take(2)
                        .collect();
                    if minute_digits.len() == 2 {
                        minute = minute_digits.parse::<u32>().ok();
                    }
                }
                return Some((hour, minute));
            }
        }
        index += norm[index..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
    }
    None
}

/// `parseWorkflowPromptToGraph` (multiOrchestrator.ts:262-401).
/// Título legível do fluxo gerado: usa um nome conhecido quando a rotina é
/// reconhecível e, fora isso, a primeira frase do pedido (cortada em 52).
/// Mesma regra de `friendlyWorkflowTitle` no TypeScript (contrato de equivalência).
fn friendly_workflow_title(clean: &str) -> String {
    let lower = clean.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| lower.contains(word));
    let known = if has(&["resumo matinal", "briefing matinal"]) {
        Some("Resumo Matinal")
    } else if has(&["golpe", "phishing", "link suspeito", "links suspeitos"]) {
        Some("Verificação de Links e Golpes")
    } else if has(&["planilha", "gastos", "despesas"]) {
        Some("Relatório em Planilha")
    } else if has(&["inglês", "ingles"]) {
        Some("Estudo de Inglês")
    } else if has(&["slide", "apresenta", "powerpoint", "pptx"]) {
        if has(&["pesquis"]) {
            Some("Pesquisa e Slides")
        } else {
            Some("Apresentação de Slides")
        }
    } else {
        None
    };
    if let Some(title) = known {
        return title.to_owned();
    }
    let first_line = clean
        .split(|c| matches!(c, '.' | '!' | '?' | ';' | '\n'))
        .next()
        .unwrap_or(clean)
        .trim();
    if first_line.is_empty() {
        return "Fluxo Criado com Flow Architect".to_owned();
    }
    if js_len(first_line) > 52 {
        format!("{}...", js_slice(first_line, 49))
    } else {
        first_line.to_owned()
    }
}

pub fn parse_workflow_prompt_to_graph(prompt: &str) -> Value {
    let clean = prompt.trim();
    let norm = normalize_token(clean);

    let (raw_hour, raw_minute) = match find_hour_match(&norm) {
        Some((hour, minute)) => (hour, minute),
        None => (8, None),
    };
    let hour = raw_hour.min(23);
    let minute = raw_minute.map(|value| value.min(59)).unwrap_or(0);

    let mut schedule_cron = "0 8 * * *".to_owned();
    let mut schedule_label = "Todos os dias às 08:00".to_owned();
    let mut schedule_enabled = false;

    if contains_word_any(&norm, &["todo dia", "diario", "diariamente", "toda manha"]) {
        schedule_cron = format!("{minute} {hour} * * *");
        schedule_label = format!("Diariamente às {hour:02}:{minute:02}");
        schedule_enabled = true;
    } else if contains_word_any(
        &norm,
        &[
            "toda semana",
            "semanal",
            "toda segunda",
            "todo domingo",
            "toda sexta",
        ],
    ) {
        let dow = if norm.contains("domingo") {
            "0"
        } else if norm.contains("sexta") {
            "5"
        } else {
            "1"
        };
        schedule_cron = format!("{minute} {hour} * * {dow}");
        schedule_label = format!("Semanalmente às {hour:02}:{minute:02}");
        schedule_enabled = true;
    }

    let mut specialists: Vec<(&str, &str, &str)> = Vec::new();
    if contains_word_any(&norm, &["ingles", "clara", "idioma", "vocabulario"]) {
        specialists.push((
            "english_tutor",
            "Clara · Professora de Inglês",
            "Prepara aula prática com tradução e pronúncia",
        ));
    }
    if contains_word_any(
        &norm,
        &["seguranca", "kira", "pdf", "golpe", "auditoria", "phishing"],
    ) {
        specialists.push((
            "sentinel_security",
            "Kira · Segurança & Auditoria",
            "Verifica riscos, links suspeitos e integridade",
        ));
    }
    if contains_word_any(
        &norm,
        &[
            "pesquisa",
            "web",
            "noticias",
            "atlas",
            "mercado",
            "tendencia",
        ],
    ) {
        specialists.push((
            "research_analyst",
            "Atlas · Deep Research",
            "Pesquisa web atualizada com fontes verificadas",
        ));
    }
    if contains_word_any(
        &norm,
        &[
            "slide",
            "slides",
            "powerpoint",
            "pptx",
            "dante",
            "apresentacao",
        ],
    ) {
        specialists.push((
            "presentation_creator",
            "Dante · Slides & Apresentações",
            "Monta roteiro e gera deck .pptx editável",
        ));
    }
    if contains_word_any(
        &norm,
        &["financas", "orcamento", "gastos", "negocios", "roi"],
    ) {
        specialists.push((
            "finance_advisor",
            "Sofia · Finanças & Negócios",
            "Consolida indicadores, metas e alertas financeiros",
        ));
    }
    if specialists.is_empty() {
        specialists.push((
            "calmon_master",
            "Calmon IA · Maestro",
            "Processa o pedido e sintetiza entregas",
        ));
    }

    // `const wantsBrain = ... || true` → sempre true.
    let wants_brain = true;
    let deliverable = detect_deliverable_kind(clean);

    let mut nodes: Vec<Value> = Vec::new();
    nodes.push(json_object(vec![
        ("id", Value::String("node-trigger".to_owned())),
        ("type", Value::String("trigger".to_owned())),
        (
            "title",
            Value::String(
                if schedule_enabled {
                    "Agendamento Cron"
                } else {
                    "Gatilho Manual / Chat"
                }
                .to_owned(),
            ),
        ),
        (
            "subtitle",
            Value::String(if schedule_enabled {
                format!("{schedule_label} ({schedule_cron})")
            } else {
                "Disparo sob demanda ou via comando".to_owned()
            }),
        ),
        (
            "iconName",
            Value::String(if schedule_enabled { "clock" } else { "zap" }.to_owned()),
        ),
        ("x", Value::from(80)),
        ("y", Value::from(190)),
        ("status", Value::String("idle".to_owned())),
        (
            "config",
            json_object(vec![
                ("cron", Value::String(schedule_cron.clone())),
                ("enabled", Value::Bool(schedule_enabled)),
            ]),
        ),
    ]));

    let mut connections: Vec<Value> = Vec::new();
    let mut previous_id = "node-trigger".to_owned();

    for (position, (role, title, subtitle)) in specialists.iter().enumerate() {
        let id = format!("node-agent-{}", position + 1);
        nodes.push(json_object(vec![
            ("id", Value::String(id.clone())),
            ("type", Value::String("agent".to_owned())),
            ("title", Value::String((*title).to_owned())),
            ("subtitle", Value::String((*subtitle).to_owned())),
            ("iconName", Value::String("bot".to_owned())),
            ("x", Value::from(380 + position as i64 * 300)),
            ("y", Value::from(190)),
            ("status", Value::String("idle".to_owned())),
            ("agentRole", Value::String((*role).to_owned())),
            (
                "config",
                json_object(vec![("prompt", Value::String(clean.to_owned()))]),
            ),
        ]));
        connections.push(json_object(vec![
            ("id", Value::String(format!("conn-{previous_id}-{id}"))),
            ("fromNodeId", Value::String(previous_id.clone())),
            ("toNodeId", Value::String(id.clone())),
        ]));
        previous_id = id;
    }

    let action_id = "node-action-finish";
    let action_title = match deliverable {
        Some(kind) => format!("Exportar .{} & Cérebro", kind.to_uppercase()),
        None if wants_brain => "Salvar no Segundo Cérebro & Avisar".to_owned(),
        None => "Notificar Conclusão".to_owned(),
    };
    let action_subtitle = match deliverable {
        Some(kind) => format!("Gera artefato .{kind} e registra memória vetorial"),
        None => "Destila resultado na memória e envia aviso no Hub".to_owned(),
    };
    nodes.push(json_object(vec![
        ("id", Value::String(action_id.to_owned())),
        ("type", Value::String("action".to_owned())),
        ("title", Value::String(action_title)),
        ("subtitle", Value::String(action_subtitle)),
        ("iconName", Value::String("sparkles".to_owned())),
        ("x", Value::from(380 + specialists.len() as i64 * 300)),
        ("y", Value::from(190)),
        ("status", Value::String("idle".to_owned())),
        (
            "config",
            json_object(vec![
                ("save_to_brain", Value::Bool(wants_brain)),
                (
                    "deliverable",
                    deliverable
                        .map(|kind| Value::String(kind.to_owned()))
                        .unwrap_or(Value::Null),
                ),
            ]),
        ),
    ]));
    connections.push(json_object(vec![
        (
            "id",
            Value::String(format!("conn-{previous_id}-{action_id}")),
        ),
        ("fromNodeId", Value::String(previous_id)),
        ("toNodeId", Value::String(action_id.to_owned())),
    ]));

    let short_title = friendly_workflow_title(&clean);

    json_object(vec![
        ("title", Value::String(short_title)),
        (
            "description",
            Value::String(if clean.is_empty() {
                "Rotina automatizada gerada pelo Agente Flow Architect.".to_owned()
            } else {
                clean.to_owned()
            }),
        ),
        ("schedule_cron", Value::String(schedule_cron)),
        ("schedule_label", Value::String(schedule_label)),
        ("schedule_enabled", Value::Bool(schedule_enabled)),
        ("nodes", Value::Array(nodes)),
        ("connections", Value::Array(connections)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::WritableDb;
    use tempfile::TempDir;

    const TEST_DDL: &str = "
CREATE TABLE app_state_snapshots (
  namespace TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE workflows (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  schedule_cron TEXT,
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  nodes_json TEXT NOT NULL DEFAULT '[]',
  edges_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'completed',
  output_summary TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT
);
";

    async fn test_db() -> (TempDir, WritableDb, WorkflowsRepository) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let db = WritableDb::connect_for_test(&path).await.unwrap();
        for statement in TEST_DDL.split(';') {
            if statement.trim().is_empty() {
                continue;
            }
            sqlx::query(statement).execute(db.pool()).await.unwrap();
        }
        let repo = WorkflowsRepository::writable(db.path()).unwrap();
        (dir, db, repo)
    }

    const NOW: &str = "2026-01-01T00:00:00.000Z";
    const T1: &str = "2026-01-02T00:00:00.000Z";
    const T2: &str = "2026-01-03T00:00:00.000Z";

    fn seed(repo: &WorkflowsRepository, workflows: Value, runs: Value) {
        repo.save_namespace(SAVED_WORKFLOWS_NAMESPACE, &workflows, NOW)
            .unwrap();
        repo.save_namespace(WORKFLOW_RUNS_NAMESPACE, &runs, NOW)
            .unwrap();
        for workflow in workflows.as_array().unwrap() {
            repo.upsert_workflow_mirror(workflow, NOW).unwrap();
        }
    }

    #[test]
    fn cron_valida_como_o_regex_do_node() {
        for valid in [
            "0 8 * * *",
            "*/5 1-3 * * 1",
            "1,2,3 0 0 0 0",
            "10-20,30/2 * * * *",
            "  0  8 * * *  ",
        ] {
            assert!(validate_cron_schedule(valid), "{valid}");
        }
        for invalid in [
            "",
            "0 8 * *",
            "0 8 * * * *",
            "a 8 * * *",
            "1,,2 8 * * *",
            "1- 8 * * *",
            "*/ 8 * * *",
            "1/2/3 8 * * *",
        ] {
            assert!(!validate_cron_schedule(invalid), "{invalid}");
        }
    }

    #[test]
    fn parser_do_prompt_replica_agenda_especialistas_e_entrega() {
        let graph = parse_workflow_prompt_to_graph(
            "Toda segunda às 9h chama o Atlas para pesquisar tendências de IA e o Dante para montar slides PowerPoint",
        );
        assert_eq!(graph["schedule_enabled"], true);
        assert_eq!(graph["title"], "Pesquisa e Slides");
        assert_eq!(graph["schedule_cron"], "0 9 * * 1");
        assert_eq!(graph["schedule_label"], "Semanalmente às 09:00");
        assert_eq!(graph["nodes"][0]["title"], "Agendamento Cron");
        let roles: Vec<&str> = graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|node| node["agentRole"].as_str())
            .collect();
        assert_eq!(roles, vec!["research_analyst", "presentation_creator"]);
        assert_eq!(graph["connections"].as_array().unwrap().len(), 3);
        assert_eq!(graph["nodes"][3]["title"], "Exportar .PPTX & Cérebro");
    }

    #[test]
    fn parser_do_prompt_com_acentos_e_hora_com_minuto() {
        let graph = parse_workflow_prompt_to_graph(
            "Todo dia às 7:30 quero um resumo matinal com minhas prioridades",
        );
        assert_eq!(graph["title"], "Resumo Matinal");
        assert_eq!(graph["schedule_cron"], "30 7 * * *");
        assert_eq!(graph["schedule_label"], "Diariamente às 07:30");
        assert_eq!(graph["nodes"][1]["agentRole"], "calmon_master");
        assert_eq!(
            graph["nodes"][1]["config"]["prompt"],
            "Todo dia às 7:30 quero um resumo matinal com minhas prioridades"
        );
    }

    #[test]
    fn parser_do_prompt_trunca_titulo_em_unidades_utf16() {
        let prompt = format!("{} 🚀 fim", "a".repeat(48));
        let graph = parse_workflow_prompt_to_graph(&prompt);
        let title = graph["title"].as_str().unwrap();
        assert_eq!(title, format!("{}...", &prompt[..49]));
        assert_eq!(graph["description"], prompt);
    }

    #[test]
    fn parser_do_prompt_sem_especialista_usa_maestro() {
        let graph = parse_workflow_prompt_to_graph("Organize minhas tarefas");
        assert_eq!(graph["schedule_enabled"], false);
        assert_eq!(graph["schedule_cron"], "0 8 * * *");
        assert_eq!(graph["nodes"][1]["agentRole"], "calmon_master");
    }

    #[tokio::test]
    async fn create_aplica_defaults_e_persiste_snapshot_e_espelho() {
        let (_dir, _db, repo) = test_db().await;
        let created = repo
            .create_workflow(&Value::Null, NOW, Some("wf_aaaaaaaaaa"))
            .unwrap();
        assert_eq!(created["id"], "wf_aaaaaaaaaa");
        assert_eq!(created["title"], "Novo Fluxo");
        assert_eq!(created["schedule_cron"], "0 8 * * *");
        assert_eq!(created["schedule_label"], "Cron 0 8 * * *");
        assert_eq!(created["schedule_enabled"], false);
        assert_eq!(created["nodes"], Value::Array(Vec::new()));
        assert_eq!(created["last_run_status"], "idle");

        let saved = repo.load_workflows().unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0], created);
        let mirrored: String = repo
            .connection()
            .query_row(
                "SELECT title FROM workflows WHERE id = 'wf_aaaaaaaaaa'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(mirrored, "Novo Fluxo");
    }

    #[tokio::test]
    async fn create_recusa_cron_invalido_quando_agendado() {
        let (_dir, _db, repo) = test_db().await;
        let error = repo
            .create_workflow(
                &serde_json::json!({"schedule_enabled": true, "schedule_cron": "invalido"}),
                NOW,
                Some("wf_bbbbbbbbbb"),
            )
            .unwrap_err();
        assert!(matches!(error, WorkflowError::Validation(detail) if detail.contains("5 campos")));
        assert!(repo.load_workflows().unwrap().is_empty());
    }

    #[tokio::test]
    async fn update_toca_campos_do_tipo_certo_e_preserva_titulo_vazio() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_workflow(&Value::Null, NOW, Some("wf_1"))
            .unwrap();

        let updated = repo
            .update_workflow(
                "wf_1",
                &serde_json::json!({
                    "title": "   ",
                    "description": "nova",
                    "nodes": [{"id": "n1"}],
                    "connections": [{"id": "c1"}],
                    "schedule_enabled": "sim",
                    "schedule_label": 12
                }),
                T1,
            )
            .unwrap();
        assert_eq!(updated["title"], "Novo Fluxo");
        assert_eq!(updated["description"], "nova");
        assert_eq!(updated["schedule_enabled"], false);
        assert_eq!(updated["schedule_label"], "Cron 0 8 * * *");
        assert_eq!(updated["nodes"], serde_json::json!([{"id": "n1"}]));
        assert_eq!(updated["updated_at"], T1);
    }

    #[tokio::test]
    async fn update_recusa_cron_invalido_e_fluxo_inexistente() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_workflow(&Value::Null, NOW, Some("wf_1"))
            .unwrap();

        let error = repo
            .update_workflow(
                "wf_1",
                &serde_json::json!({"schedule_cron": "x", "schedule_enabled": true}),
                T1,
            )
            .unwrap_err();
        assert!(matches!(error, WorkflowError::Validation(_)));

        let error = repo
            .update_workflow("wf_404", &Value::Null, T2)
            .unwrap_err();
        assert!(matches!(error, WorkflowError::NotFound(_)));
        // O 404 não pode persistir nada.
        assert_eq!(repo.load_workflows().unwrap()[0]["updated_at"], NOW);
    }

    #[tokio::test]
    async fn delete_remove_e_e_idempotente_persistindo_o_snapshot() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_workflow(&Value::Null, NOW, Some("wf_1"))
            .unwrap();
        repo.create_workflow(&Value::Null, NOW, Some("wf_2"))
            .unwrap();

        repo.delete_workflow("wf_1", T1).unwrap();
        let remaining = repo.load_workflows().unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0]["id"], "wf_2");

        // Delete inexistente: 200 no Express e snapshot re-gravado (só wf_2).
        repo.delete_workflow("wf_1", T2).unwrap();
        assert_eq!(repo.load_workflows().unwrap().len(), 1);
        let updated_at: String = repo
            .connection()
            .query_row(
                "SELECT updated_at FROM app_state_snapshots WHERE namespace = 'saved_workflows'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(updated_at, T2);
    }

    #[tokio::test]
    async fn runs_sao_cortadas_em_60_ao_persistir() {
        let (_dir, _db, repo) = test_db().await;
        let runs: Value = Value::Array(
            (0..70)
                .map(|index| serde_json::json!({"id": format!("run_{index}")}))
                .collect(),
        );
        seed(&repo, Value::Array(Vec::new()), runs);
        repo.create_workflow(&Value::Null, NOW, Some("wf_1"))
            .unwrap();
        let saved = repo.load_runs().unwrap();
        assert_eq!(saved.len(), 60);
        assert_eq!(saved[0]["id"], "run_0");
    }

    fn run_record(id: &str, status: &str, finished_at: &str) -> Value {
        serde_json::json!({
            "id": id,
            "workflow_id": "wf_1",
            "workflow_title": "Fluxo",
            "status": status,
            "steps": [{"node_id": "n1", "title": "Gatilho", "status": "success", "output": "ok", "duration_ms": 45}],
            "summary": "resumo",
            "started_at": finished_at,
            "finished_at": finished_at,
        })
    }

    #[tokio::test]
    async fn persist_run_atualiza_o_fluxo_e_grava_run_e_memorias() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_workflow(&Value::Null, NOW, Some("wf_1"))
            .unwrap();
        let run = run_record("run_1", "error", T1);
        repo.persist_run(
            "wf_1",
            &run,
            &[
                serde_json::json!({"id": "mem_1"}),
                serde_json::json!({"id": "mem_2"}),
            ],
            T1,
        )
        .unwrap();

        let saved = repo.load_workflows().unwrap();
        assert_eq!(saved[0]["last_run_at"], T1);
        assert_eq!(saved[0]["last_run_status"], "error");
        assert_eq!(saved[0]["updated_at"], T1);
        let runs = repo.load_runs().unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0], run);
        let brain: Value = serde_json::from_str(
            &repo
                .connection()
                .query_row(
                    "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'brain_memories'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap(),
        )
        .unwrap();
        // O prefixo de cada memória reproduz o unshift dos nós no Node.
        assert_eq!(brain, serde_json::json!([{"id": "mem_2"}, {"id": "mem_1"}]));
        let mirrored: String = repo
            .connection()
            .query_row(
                "SELECT updated_at FROM workflows WHERE id = 'wf_1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(mirrored, T1);
    }

    #[tokio::test]
    async fn persist_run_corta_runs_em_60_e_memorias_em_300() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_workflow(&Value::Null, NOW, Some("wf_1"))
            .unwrap();
        let runs: Value = Value::Array(
            (0..70)
                .map(|index| serde_json::json!({"id": format!("run_{index}")}))
                .collect(),
        );
        let brain: Value = Value::Array(
            (0..300)
                .map(|index| serde_json::json!({"id": format!("mem_old_{index}")}))
                .collect(),
        );
        repo.save_namespace(WORKFLOW_RUNS_NAMESPACE, &runs, NOW)
            .unwrap();
        repo.save_namespace(crate::BRAIN_MEMORIES_NAMESPACE, &brain, NOW)
            .unwrap();

        let run = run_record("run_novo", "success", T2);
        repo.persist_run("wf_1", &run, &[serde_json::json!({"id": "mem_nova"})], T2)
            .unwrap();

        let saved = repo.load_runs().unwrap();
        assert_eq!(saved.len(), 60);
        assert_eq!(saved[0]["id"], "run_novo");
        let brain = repo
            .load_namespace(crate::BRAIN_MEMORIES_NAMESPACE)
            .unwrap();
        assert_eq!(brain.len(), 300);
        assert_eq!(brain[0]["id"], "mem_nova");
    }

    #[tokio::test]
    async fn persist_run_de_fluxo_removido_grava_so_o_run() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_workflow(&Value::Null, NOW, Some("wf_1"))
            .unwrap();
        repo.delete_workflow("wf_1", NOW).unwrap();

        repo.persist_run("wf_1", &run_record("run_1", "success", T1), &[], T1)
            .unwrap();
        assert!(repo.load_workflows().unwrap().is_empty());
        assert_eq!(repo.load_runs().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn generate_usa_o_parser_e_recusa_prompt_vazio() {
        let (_dir, _db, repo) = test_db().await;
        let error = repo
            .generate_workflow(&serde_json::json!({"prompt": "   "}), NOW, None)
            .unwrap_err();
        assert!(matches!(error, WorkflowError::Validation(_)));

        let created = repo
            .generate_workflow(
                &serde_json::json!({"prompt": "Todo dia às 8h quero um resumo"}),
                NOW,
                Some("wf_gen"),
            )
            .unwrap();
        assert_eq!(created["id"], "wf_gen");
        assert_eq!(created["schedule_cron"], "0 8 * * *");
        assert_eq!(created["schedule_enabled"], true);
        assert_eq!(repo.load_workflows().unwrap()[0], created);
    }

    #[test]
    fn semantica_js_dos_helpers() {
        assert_eq!(js_string(&serde_json::json!(0)), "0");
        assert_eq!(js_string(&serde_json::json!([1, "a"])), "1,a");
        assert_eq!(js_string(&serde_json::json!({"a": 1})), "[object Object]");
        assert!(!js_truthy(&serde_json::json!(0)));
        assert!(js_truthy(&serde_json::json!("false")));
        assert_eq!(js_slice("áéíóú", 2), "áé");
        assert_eq!(js_len("ação🚀"), 6);
        let mut value = serde_json::json!({"a": 1.0, "b": [2.0, 2.5]});
        normalize_js_numbers(&mut value);
        assert_eq!(value, serde_json::json!({"a": 1, "b": [2, 2.5]}));
    }
}
