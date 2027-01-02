//! Repositório de escrita do domínio `workspace` (Fase 5, Lote E).
//!
//! Espelha as escritas de `server/routes/workspaceRouter.ts` que não dependem
//! de IA, WebSocket, binários/downloads ou do disco do processo Node:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`WorkspaceRepository::delete_project`] | `DELETE /workspace/projects/:id` |
//! | [`WorkspaceRepository::add_memory`] | `POST /workspace/projects/:id/memory` |
//! | [`WorkspaceRepository::rollback`] | `POST /workspace/projects/:id/rollback` |
//! | [`WorkspaceRepository::dockerize`] | `POST /workspace/projects/:id/dockerize` |
//! | [`WorkspaceRepository::write_project_file`] | `POST /workspace/projects/:id/files/write` |
//!
//! ## O que é persistido (mesmo `persistWorkspace` do Node)
//!
//! `persistWorkspace` grava QUATRO namespaces de `app_state_snapshots` a cada
//! mutação: `workspace_projects`, `ide_files`, `ide_checkpoints` (cortado em
//! 60) e `project_memories` (entradas de `Map`). Toda operação Rust lê os
//! quatro snapshots dentro de `BEGIN IMMEDIATE`, aplica a mesma mutação do
//! Express e regrava os quatro na mesma transação, sem headers de estado:
//! o snapshot é a fonte da verdade do escritor (ADR-008).
//!
//! O `ide/apply` e o `ide/checkpoints/:id/restore` continuam no Express: eles
//! emitem evento WebSocket e gravam auditoria no Node.

use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

use crate::workflows::js_truthy;
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Namespace de `serverState.workspaceProjects`.
pub const WORKSPACE_PROJECTS_NAMESPACE: &str = "workspace_projects";
/// Namespace de `serverState.ideFiles`.
pub const IDE_FILES_NAMESPACE: &str = "ide_files";
/// Namespace de `serverState.ideCheckpoints`.
pub const IDE_CHECKPOINTS_NAMESPACE: &str = "ide_checkpoints";
/// Namespace de `Array.from(serverState.projectMemories.entries())`.
pub const PROJECT_MEMORIES_NAMESPACE: &str = "project_memories";
/// `persistWorkspace` grava `ideCheckpoints.slice(0, 60)`.
pub const MAX_PERSISTED_CHECKPOINTS: usize = 60;

/// `maintenanceRepo.ts:31-38` (mesmo upsert de `saveStateNamespace`).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";

/// `maintenanceRepo.ts:44-47` (`loadStateNamespace`).
pub const LOAD_STATE_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";

/// Extensões aceitas pela IDE (`normalizeSafeIdePath`), mantidas aqui como
/// referência do domínio. As rotas que a usam (`export-zip`, `ide/apply`) ainda
/// estão no Express.
pub const ALLOWED_IDE_EXTENSIONS: &[&str] = &[
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".css", ".scss", ".html", ".py",
    ".yml", ".yaml", ".txt", ".sh", ".sql",
];

/// Erro das operações do domínio: 400/403/404 da rota ou falha do SQLite.
#[derive(Debug)]
pub enum WorkspaceError {
    /// Mesma mensagem `{error:{code,message}}` do `fail(...)` do Express.
    NotFound { code: &'static str, detail: String },
    /// Bloqueio de segurança do domínio (403 no Express).
    Forbidden { code: &'static str, detail: String },
    /// Entrada inválida (400 no Express).
    Invalid { code: &'static str, detail: String },
    /// Falha do SQLite/serialização.
    Storage(StorageError),
}

impl WorkspaceError {
    pub fn not_found(code: &'static str, detail: impl Into<String>) -> Self {
        Self::NotFound {
            code,
            detail: detail.into(),
        }
    }

    pub fn forbidden(code: &'static str, detail: impl Into<String>) -> Self {
        Self::Forbidden {
            code,
            detail: detail.into(),
        }
    }

    pub fn invalid(code: &'static str, detail: impl Into<String>) -> Self {
        Self::Invalid {
            code,
            detail: detail.into(),
        }
    }
}

impl From<StorageError> for WorkspaceError {
    fn from(value: StorageError) -> Self {
        Self::Storage(value)
    }
}

impl From<rusqlite::Error> for WorkspaceError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Storage(StorageError::Rusqlite(value))
    }
}

impl std::fmt::Display for WorkspaceError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound { detail, .. }
            | Self::Forbidden { detail, .. }
            | Self::Invalid { detail, .. } => formatter.write_str(detail),
            Self::Storage(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for WorkspaceError {}

/// Entrada de `POST /workspace/projects/:id/files/write`.
#[derive(Debug, Clone)]
pub struct WriteProjectFileInput<'a> {
    pub project_id: &'a str,
    pub file_path: &'a str,
    pub content: &'a str,
    pub reason: &'a str,
    pub agent_name: &'a str,
    pub vault_locked: bool,
    pub now: &'a str,
    /// Injetado na equivalência; na rota é gerado (`chk_<8 hex>`).
    pub checkpoint_id: Option<&'a str>,
}

/// Repositório do domínio `workspace` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct WorkspaceRepository {
    conn: Connection,
}

impl WorkspaceRepository {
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

    /// Id opaco `<prefixo>_<hex>` (formato de `crypto.randomBytes(...)`).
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

    /// `workspace_projects` como array (ausente/inválido → vazio).
    pub fn load_projects(&self) -> Result<Vec<Value>, StorageError> {
        self.load_array(WORKSPACE_PROJECTS_NAMESPACE)
    }

    /// `ide_files` como array.
    pub fn load_ide_files(&self) -> Result<Vec<Value>, StorageError> {
        self.load_array(IDE_FILES_NAMESPACE)
    }

    /// `ide_checkpoints` como array (snapshot já cortado em 60).
    pub fn load_checkpoints(&self) -> Result<Vec<Value>, StorageError> {
        self.load_array(IDE_CHECKPOINTS_NAMESPACE)
    }

    /// `project_memories` como pares `[chave, valor]` (mesmo filtro do
    /// `restoreMapFromNamespace`: chave e valor precisam ser truthy).
    pub fn load_memories(&self) -> Result<Vec<(String, Value)>, StorageError> {
        let raw: Option<String> = self
            .conn
            .query_row(LOAD_STATE_SQL, [PROJECT_MEMORIES_NAMESPACE], |row| {
                row.get(0)
            })
            .optional()?;
        let Some(raw) = raw else {
            return Ok(Vec::new());
        };
        let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(&raw) else {
            return Ok(Vec::new());
        };
        let mut memories = Vec::new();
        for entry in entries {
            let Value::Array(pair) = entry else {
                continue;
            };
            let Some(Value::String(key)) = pair.first() else {
                continue;
            };
            let Some(value) = pair.get(1) else {
                continue;
            };
            if !key.is_empty() && js_truthy(value) {
                memories.push((key.clone(), value.clone()));
            }
        }
        Ok(memories)
    }

    fn load_array(&self, namespace: &str) -> Result<Vec<Value>, StorageError> {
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
            _ => Vec::new(),
        })
    }

    // ---------------------------------------------------------------- escrita

    /// `DELETE /workspace/projects/:id`: remove do snapshot e da memória do
    /// projeto; inexistente → 404 `project_not_found` sem persistir.
    pub fn delete_project(&self, project_id: &str) -> Result<Value, WorkspaceError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut projects = self.load_projects()?;
        let mut memories = self.load_memories()?;
        let before = projects.len();
        projects.retain(|project| {
            !matches!(project.get("id"), Some(Value::String(value)) if value == project_id)
        });
        if projects.len() == before {
            return Err(WorkspaceError::not_found(
                "project_not_found",
                "Projeto não encontrado no workspace.",
            ));
        }
        memories.retain(|(key, _)| key != project_id);
        self.persist(
            &projects,
            &self.load_ide_files()?,
            &self.load_checkpoints()?,
            &memories,
        )?;
        tx.commit()?;
        Ok(json_object(vec![
            ("deleted", Value::Bool(true)),
            ("project_id", Value::String(project_id.to_owned())),
        ]))
    }

    /// `POST /workspace/projects/:id/memory`: `unshift` da entrada
    /// `{ id, ...body, created_at }` na lista do projeto (201).
    pub fn add_memory(
        &self,
        project_id: &str,
        body: &Value,
        now: &str,
        entry_id: Option<&str>,
    ) -> Result<Value, WorkspaceError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let projects = self.load_projects()?;
        let files = self.load_ide_files()?;
        let checkpoints = self.load_checkpoints()?;
        let mut memories = self.load_memories()?;

        let mut entry = Map::new();
        let id = match entry_id {
            Some(id) => id.to_owned(),
            None => format!("pm_{}", epoch_millis()),
        };
        entry.insert("id".to_owned(), Value::String(id));
        spread_into(&mut entry, body);
        entry.insert("created_at".to_owned(), Value::String(now.to_owned()));
        let entry = Value::Object(entry);

        match memories.iter_mut().find(|(key, _)| key == project_id) {
            Some((_, list)) => match list {
                Value::Array(items) => items.insert(0, entry.clone()),
                other => *other = Value::Array(vec![entry.clone()]),
            },
            None => memories.push((project_id.to_owned(), Value::Array(vec![entry.clone()]))),
        }
        self.persist(&projects, &files, &checkpoints, &memories)?;
        tx.commit()?;
        Ok(entry)
    }

    /// `POST /workspace/projects/:id/rollback`: desfaz o checkpoint mais
    /// recente no arquivo correspondente; sem checkpoint → 404.
    pub fn rollback(&self, now: &str) -> Result<Value, WorkspaceError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let projects = self.load_projects()?;
        let mut files = self.load_ide_files()?;
        let checkpoints = self.load_checkpoints()?;
        let memories = self.load_memories()?;

        let Some(latest) = checkpoints.first() else {
            return Err(WorkspaceError::not_found(
                "checkpoint_not_found",
                "Nenhum checkpoint disponível para rollback neste projeto.",
            ));
        };
        if let Some(file) = files.iter_mut().find(|file| {
            matches!(
                (file.get("path"), latest.get("file_path")),
                (Some(Value::String(left)), Some(Value::String(right))) if left == right
            )
        }) {
            if let Some(object) = file.as_object_mut() {
                object.insert(
                    "content".to_owned(),
                    latest
                        .get("previous_content")
                        .cloned()
                        .unwrap_or(Value::Null),
                );
                object.insert("updated_at".to_owned(), Value::String(now.to_owned()));
            }
        }
        self.persist(&projects, &files, &checkpoints, &memories)?;
        tx.commit()?;

        let mut response = Map::new();
        response.insert("status".to_owned(), Value::String("rolled_back".to_owned()));
        if let Some(value) = latest.get("id") {
            response.insert("checkpoint_id".to_owned(), value.clone());
        }
        if let Some(value) = latest.get("file_path") {
            response.insert("file_path".to_owned(), value.clone());
        }
        Ok(Value::Object(response))
    }

    /// `POST /workspace/projects/:id/dockerize`: cria/atualiza o `Dockerfile`
    /// em `ide_files` e persiste.
    pub fn dockerize(&self, project_id: &str, now: &str) -> Result<Value, WorkspaceError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let projects = self.load_projects()?;
        let mut files = self.load_ide_files()?;
        let checkpoints = self.load_checkpoints()?;
        let memories = self.load_memories()?;

        const DOCKERFILE: &str = "FROM node:22-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD [\"npm\", \"start\"]\n";
        match files.iter_mut().find(
            |file| matches!(file.get("path"), Some(Value::String(path)) if path == "Dockerfile"),
        ) {
            Some(existing) => {
                let object = existing.as_object_mut().expect("Dockerfile é objeto");
                object.insert("content".to_owned(), Value::String(DOCKERFILE.to_owned()));
                object.insert("updated_at".to_owned(), Value::String(now.to_owned()));
            }
            None => files.push(json_object(vec![
                ("path", Value::String("Dockerfile".to_owned())),
                ("language", Value::String("dockerfile".to_owned())),
                ("content", Value::String(DOCKERFILE.to_owned())),
                ("protected", Value::Bool(false)),
                ("updated_at", Value::String(now.to_owned())),
            ])),
        }
        self.persist(&projects, &files, &checkpoints, &memories)?;
        tx.commit()?;
        Ok(json_object(vec![
            ("status", Value::String("dockerized".to_owned())),
            ("project_id", Value::String(project_id.to_owned())),
            (
                "files",
                Value::Array(vec![Value::String("Dockerfile".to_owned())]),
            ),
        ]))
    }

    /// `POST /workspace/projects/:id/files/write`: mesma cadeia de segurança
    /// do Express (hard-block, path guard, vault lock), cria checkpoint e
    /// persiste os quatro namespaces.
    pub fn write_project_file(
        &self,
        input: WriteProjectFileInput<'_>,
    ) -> Result<Value, WorkspaceError> {
        let WriteProjectFileInput {
            project_id,
            file_path,
            content,
            reason,
            agent_name,
            vault_locked,
            now,
            checkpoint_id,
        } = input;

        if file_path.is_empty() {
            return Err(WorkspaceError::invalid(
                "missing_file_path",
                "Caminho de arquivo obrigatório.",
            ));
        }
        if is_hard_blocked_workspace_path(file_path) {
            return Err(WorkspaceError::forbidden(
                "protected_file",
                "Edição de segredos e bancos de dados é bloqueada nesta rota.",
            ));
        }

        let tx = ImmediateTx::begin(&self.conn)?;
        let projects = self.load_projects()?;
        let mut files = self.load_ide_files()?;
        let mut checkpoints = self.load_checkpoints()?;
        let memories = self.load_memories()?;

        // A rota usa `String(p.id) === String(req.params.id)` (não `!==`).
        let project_path = projects
            .iter()
            .find(|project| {
                project
                    .get("id")
                    .map(|value| crate::workflows::js_string(value) == project_id)
                    .unwrap_or(false)
            })
            .and_then(|project| project.get("path"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let base_dir = if !project_path.is_empty() && Path::new(project_path).exists() {
            PathBuf::from(project_path)
        } else {
            std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
        };
        resolve_safe_project_path(&base_dir, file_path)
            .map_err(|message| WorkspaceError::invalid("path_outside_workspace", message))?;
        if is_protected_secret_path(file_path) && vault_locked {
            return Err(WorkspaceError::forbidden(
                "vault_locked",
                "Vault Lock ativo: edição de arquivo sensível bloqueada.",
            ));
        }

        let checkpoint_id = match checkpoint_id {
            Some(id) => id.to_owned(),
            None => self.generate_id("chk", 8)?,
        };
        let previous_content = files
            .iter()
            .find(|file| {
                matches!(file.get("path"), Some(Value::String(path)) if path == file_path)
                    && file.get("project_id").and_then(Value::as_str) == Some(project_id)
            })
            .and_then(|file| file.get("content"))
            .filter(|value| js_truthy(value))
            .cloned()
            .unwrap_or_else(|| Value::String(String::new()));

        let file = match files.iter_mut().find(|file| {
            matches!(file.get("path"), Some(Value::String(path)) if path == file_path)
                && file.get("project_id").and_then(Value::as_str) == Some(project_id)
        }) {
            Some(existing) => {
                let object = existing.as_object_mut().expect("ide file é objeto");
                object.insert(
                    "project_id".to_owned(),
                    Value::String(project_id.to_owned()),
                );
                object.insert("content".to_owned(), Value::String(content.to_owned()));
                object.insert("updated_at".to_owned(), Value::String(now.to_owned()));
                existing.clone()
            }
            None => {
                let created = json_object(vec![
                    ("project_id", Value::String(project_id.to_owned())),
                    ("path", Value::String(file_path.to_owned())),
                    (
                        "language",
                        Value::String(if file_path.ends_with(".md") {
                            "markdown".to_owned()
                        } else {
                            "typescript".to_owned()
                        }),
                    ),
                    ("content", Value::String(content.to_owned())),
                    (
                        "protected",
                        Value::Bool(is_protected_secret_path(file_path)),
                    ),
                    ("updated_at", Value::String(now.to_owned())),
                ]);
                files.push(created.clone());
                created
            }
        };

        let checkpoint = json_object(vec![
            ("id", Value::String(checkpoint_id)),
            ("file_path", Value::String(file_path.to_owned())),
            ("label", Value::String(reason.to_owned())),
            ("agent_name", Value::String(agent_name.to_owned())),
            ("previous_content", previous_content),
            ("new_content", Value::String(content.to_owned())),
            ("created_at", Value::String(now.to_owned())),
        ]);
        checkpoints.insert(0, checkpoint.clone());
        self.persist(&projects, &files, &checkpoints, &memories)?;
        tx.commit()?;

        Ok(json_object(vec![
            ("status", Value::String("saved".to_owned())),
            ("file", file),
            ("checkpoint", checkpoint),
        ]))
    }

    /// `persistWorkspace`: os quatro namespaces com checkpoints em 60.
    fn persist(
        &self,
        projects: &[Value],
        files: &[Value],
        checkpoints: &[Value],
        memories: &[(String, Value)],
    ) -> Result<(), StorageError> {
        let now = self.now_iso()?;
        self.save_namespace(
            WORKSPACE_PROJECTS_NAMESPACE,
            &Value::Array(projects.to_vec()),
            &now,
        )?;
        self.save_namespace(IDE_FILES_NAMESPACE, &Value::Array(files.to_vec()), &now)?;
        let trimmed: Vec<Value> = checkpoints
            .iter()
            .take(MAX_PERSISTED_CHECKPOINTS)
            .cloned()
            .collect();
        self.save_namespace(IDE_CHECKPOINTS_NAMESPACE, &Value::Array(trimmed), &now)?;
        let entries: Vec<Value> = memories
            .iter()
            .map(|(key, value)| Value::Array(vec![Value::String(key.clone()), value.clone()]))
            .collect();
        self.save_namespace(PROJECT_MEMORIES_NAMESPACE, &Value::Array(entries), &now)?;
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
}

/// `{ ...target, ...source }` do JS (objeto ou array; null/outros não somam).
fn spread_into(target: &mut Map<String, Value>, source: &Value) {
    match source {
        Value::Object(fields) => {
            for (key, value) in fields {
                target.insert(key.clone(), value.clone());
            }
        }
        Value::Array(items) => {
            for (index, value) in items.iter().enumerate() {
                target.insert(index.to_string(), value.clone());
            }
        }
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

/// `Date.now()`.
fn epoch_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Regras de segurança do domínio (porte de serverHardening/sentinelSecurity).
// ---------------------------------------------------------------------------

/// Normaliza separadores para `/` e minúsculas (as regexes do Node são
/// case-insensitive e aceitam `\` e `/`).
fn normalized_path(file_path: &str) -> String {
    file_path.trim().replace('\\', "/").to_ascii_lowercase()
}

/// `(^|[\\/])name(\.|$)` sobre o caminho normalizado.
fn has_segment_dot_name(path: &str, name: &str) -> bool {
    let mut search = path;
    while let Some(position) = search.find(name) {
        let absolute = path.len() - search.len() + position;
        let before_ok = absolute == 0 || path[..absolute].ends_with('/');
        let after = absolute + name.len();
        let after_ok = after == path.len() || path[after..].starts_with('.');
        if before_ok && after_ok {
            return true;
        }
        search = &search[position + 1..];
    }
    false
}

/// `isProtectedSecretPath` (sentinelSecurity.ts:51-60).
pub fn is_protected_secret_path(file_path: &str) -> bool {
    let path = normalized_path(file_path);
    if path.is_empty() {
        return false;
    }
    has_segment_dot_name(&path, ".env")
        || path.ends_with(".pem")
        || path.ends_with(".key")
        || path.contains("id_rsa")
        || path.contains("secret.json")
        || path.contains("secrets.json")
        || path.contains("credentials.json")
        || path.contains("keystore")
        || path.contains("senha.txt")
        || path.contains("senhas.txt")
        || path.contains("password.")
        || path.contains("passwords.")
}

/// `isHardBlockedWorkspacePath` (sentinelSecurity.ts:66-77).
pub fn is_hard_blocked_workspace_path(file_path: &str) -> bool {
    let path = normalized_path(file_path);
    if path.is_empty() {
        return false;
    }
    let database_suffix = [".db", ".sqlite", ".sqlite3"].iter().any(|suffix| {
        let trimmed = [
            format!("{suffix}-wal"),
            format!("{suffix}-shm"),
            format!("{suffix}-journal"),
        ]
        .iter()
        .any(|variant| path.ends_with(variant.as_str()));
        path.ends_with(suffix) || trimmed
    });
    has_segment_dot_name(&path, ".env")
        || database_suffix
        || path.ends_with(".secret")
        || path.ends_with(".pem")
        || path.ends_with(".key")
        || path.ends_with("/.worker-token")
        || path == ".worker-token"
        || matches!(
            path.rsplit('/').next().unwrap_or(""),
            "secret.json" | "secrets.json" | "credentials.json"
        )
}

/// `resolveSafeProjectFilePath` (serverHardening.ts): barra `.git`, aceita só
/// caminhos dentro da raiz do projeto e devolve o caminho absoluto lexical.
pub fn resolve_safe_project_path(base_dir: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let cleaned = relative_path
        .replace('\\', "/")
        .trim_start_matches('/')
        .trim()
        .to_owned();
    if cleaned.is_empty() || cleaned.contains('\0') {
        return Err("Caminho de arquivo inválido.".to_owned());
    }
    let lower = cleaned.to_ascii_lowercase();
    if lower.split('/').any(|segment| segment == ".git") {
        return Err("Acesso direto ao diretório interno .git nao é permitido.".to_owned());
    }

    let resolved_base = lexical_absolute(base_dir);
    let resolved_target = lexical_normalize(&resolved_base.join(&cleaned));
    if resolved_target != resolved_base && !resolved_target.starts_with(&resolved_base) {
        return Err("Caminho fora do diretório permitido do projeto.".to_owned());
    }
    Ok(resolved_target)
}

fn lexical_absolute(path: &Path) -> PathBuf {
    if path.is_absolute() {
        lexical_normalize(path)
    } else {
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        lexical_normalize(&cwd.join(path))
    }
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::RootDir => out.push(std::path::MAIN_SEPARATOR.to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(part) => out.push(part),
        }
    }
    out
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
";

    async fn test_db() -> (TempDir, WritableDb, WorkspaceRepository) {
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
        let repo = WorkspaceRepository::writable(db.path()).unwrap();
        (dir, db, repo)
    }

    const NOW: &str = "2026-01-01T00:00:00.000Z";
    const T1: &str = "2026-01-02T00:00:00.000Z";
    const T2: &str = "2026-01-03T00:00:00.000Z";

    fn seed(
        repo: &WorkspaceRepository,
        projects: Value,
        files: Value,
        checkpoints: Value,
        memories: Value,
    ) {
        repo.save_namespace(WORKSPACE_PROJECTS_NAMESPACE, &projects, NOW)
            .unwrap();
        repo.save_namespace(IDE_FILES_NAMESPACE, &files, NOW)
            .unwrap();
        repo.save_namespace(IDE_CHECKPOINTS_NAMESPACE, &checkpoints, NOW)
            .unwrap();
        repo.save_namespace(PROJECT_MEMORIES_NAMESPACE, &memories, NOW)
            .unwrap();
    }

    #[test]
    fn path_guard_bloqueia_escape_e_git() {
        let base = std::env::temp_dir();
        assert!(resolve_safe_project_path(&base, "server/routes").is_ok());
        assert!(resolve_safe_project_path(&base, "../fora").is_err());
        assert!(resolve_safe_project_path(&base, ".git/config").is_err());
        assert!(resolve_safe_project_path(&base, "a/../b").is_ok());
        assert!(resolve_safe_project_path(&base, "").is_err());
    }

    #[test]
    fn seguranca_do_dominio_espelha_os_padroes_do_node() {
        for blocked in [
            ".env",
            ".env.local",
            "sub/.env.production",
            "brain.db",
            "x.sqlite-wal",
            "chave.pem",
            "id.key",
            "sub/.worker-token",
            "secrets.json",
            "sub/credentials.json",
        ] {
            assert!(is_hard_blocked_workspace_path(blocked), "{blocked}");
        }
        for allowed in ["server.ts", "docs/leia.md", "src/app.tsx", "brain.db.txt"] {
            assert!(!is_hard_blocked_workspace_path(allowed), "{allowed}");
        }
        for secret in [
            ".env",
            "x.pem",
            "id_rsa",
            "secrets.json",
            "senha.txt",
            "password.json",
            "meu.keystore",
        ] {
            assert!(is_protected_secret_path(secret), "{secret}");
        }
        assert!(!is_protected_secret_path("src/app.ts"));
    }

    #[tokio::test]
    async fn delete_remove_projeto_e_memoria_ou_404() {
        let (_dir, _db, repo) = test_db().await;
        seed(
            &repo,
            serde_json::json!([{"id":"p1","name":"A"},{"id":"p2"}]),
            serde_json::json!([]),
            serde_json::json!([]),
            serde_json::json!([["p1",[{"id":"m1"}]],["p2",[{"id":"m2"}]]]),
        );
        let response = repo.delete_project("p1").unwrap();
        assert_eq!(
            response,
            serde_json::json!({"deleted":true,"project_id":"p1"})
        );
        assert_eq!(repo.load_projects().unwrap().len(), 1);
        assert_eq!(repo.load_memories().unwrap().len(), 1);

        let error = repo.delete_project("p1").unwrap_err();
        assert!(
            matches!(error, WorkspaceError::NotFound { code, .. } if code == "project_not_found")
        );
    }

    #[tokio::test]
    async fn memoria_faz_unshift_e_persiste() {
        let (_dir, _db, repo) = test_db().await;
        seed(
            &repo,
            serde_json::json!([]),
            serde_json::json!([]),
            serde_json::json!([]),
            serde_json::json!([]),
        );
        let entry = repo
            .add_memory(
                "p1",
                &serde_json::json!({"texto":"oi","id":"do-body"}),
                T1,
                Some("pm_fixo"),
            )
            .unwrap();
        // O spread do body sobrescreve o id gerado, como no JS.
        assert_eq!(entry["id"], "do-body");
        assert_eq!(entry["created_at"], T1);
        let memories = repo.load_memories().unwrap();
        assert_eq!(memories[0].0, "p1");
        assert_eq!(memories[0].1[0]["texto"], "oi");
    }

    #[tokio::test]
    async fn rollback_desfaz_o_checkpoint_mais_recente() {
        let (_dir, _db, repo) = test_db().await;
        seed(
            &repo,
            serde_json::json!([]),
            serde_json::json!([{"path":"src/a.ts","content":"novo","updated_at":NOW}]),
            serde_json::json!([{"id":"chk_1","file_path":"src/a.ts","previous_content":"antigo"},{"id":"chk_0","file_path":"outro"}]),
            serde_json::json!([]),
        );
        let response = repo.rollback(T1).unwrap();
        assert_eq!(response["status"], "rolled_back");
        assert_eq!(response["checkpoint_id"], "chk_1");
        assert_eq!(repo.load_ide_files().unwrap()[0]["content"], "antigo");
        assert_eq!(repo.load_ide_files().unwrap()[0]["updated_at"], T1);
    }

    #[tokio::test]
    async fn rollback_sem_checkpoint_e_404_sem_persistir() {
        let (_dir, _db, repo) = test_db().await;
        let error = repo.rollback(T1).unwrap_err();
        assert!(
            matches!(error, WorkspaceError::NotFound { code, .. } if code == "checkpoint_not_found")
        );
    }

    #[tokio::test]
    async fn dockerize_cria_e_atualiza_o_dockerfile() {
        let (_dir, _db, repo) = test_db().await;
        let response = repo.dockerize("p1", T1).unwrap();
        assert_eq!(
            response,
            serde_json::json!({"status":"dockerized","project_id":"p1","files":["Dockerfile"]})
        );
        let files = repo.load_ide_files().unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0]["language"], "dockerfile");
        repo.dockerize("p1", T2).unwrap();
        let files = repo.load_ide_files().unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0]["updated_at"], T2);
    }

    #[tokio::test]
    async fn files_write_guarda_checkpoint_e_recusa_segredo_bloqueado() {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path().join("proj");
        std::fs::create_dir_all(&project_dir).unwrap();
        let (_db_dir, _db, repo) = test_db().await;
        seed(
            &repo,
            serde_json::json!([
                {"id":"p1","path": project_dir.to_string_lossy()},
                {"id":"p2","path": project_dir.to_string_lossy()}
            ]),
            serde_json::json!([]),
            serde_json::json!([]),
            serde_json::json!([]),
        );

        let saved = repo
            .write_project_file(WriteProjectFileInput {
                project_id: "p1",
                file_path: "src/a.ts",
                content: "const a = 1;",
                reason: "teste",
                agent_name: "ana",
                vault_locked: true,
                now: T1,
                checkpoint_id: Some("chk_fixo"),
            })
            .unwrap();
        assert_eq!(saved["status"], "saved");
        assert_eq!(saved["checkpoint"]["id"], "chk_fixo");
        assert_eq!(saved["file"]["language"], "typescript");
        assert_eq!(saved["file"]["project_id"], "p1");
        let second_project_file = repo
            .write_project_file(WriteProjectFileInput {
                project_id: "p2",
                file_path: "src/a.ts",
                content: "const b = 2;",
                reason: "outro projeto",
                agent_name: "ana",
                vault_locked: false,
                now: T2,
                checkpoint_id: Some("chk_p2"),
            })
            .unwrap();
        assert_eq!(second_project_file["file"]["project_id"], "p2");
        let files = repo.load_ide_files().unwrap();
        assert_eq!(files.len(), 2);
        assert!(files
            .iter()
            .any(|file| file["project_id"] == "p1" && file["content"] == "const a = 1;"));
        assert!(files
            .iter()
            .any(|file| file["project_id"] == "p2" && file["content"] == "const b = 2;"));

        let error = repo
            .write_project_file(WriteProjectFileInput {
                project_id: "p1",
                file_path: "brain.db",
                content: "x",
                reason: "teste",
                agent_name: "ana",
                vault_locked: false,
                now: T2,
                checkpoint_id: None,
            })
            .unwrap_err();
        assert!(
            matches!(error, WorkspaceError::Forbidden { code, .. } if code == "protected_file")
        );

        let error = repo
            .write_project_file(WriteProjectFileInput {
                project_id: "p1",
                file_path: ".env",
                content: "x",
                reason: "teste",
                agent_name: "ana",
                vault_locked: true,
                now: T2,
                checkpoint_id: None,
            })
            .unwrap_err();
        // .env é hard-blocked antes do vault lock.
        assert!(
            matches!(error, WorkspaceError::Forbidden { code, .. } if code == "protected_file")
        );

        let error = repo
            .write_project_file(WriteProjectFileInput {
                project_id: "p1",
                file_path: "../fora.ts",
                content: "x",
                reason: "teste",
                agent_name: "ana",
                vault_locked: false,
                now: T2,
                checkpoint_id: None,
            })
            .unwrap_err();
        assert!(
            matches!(error, WorkspaceError::Invalid { code, .. } if code == "path_outside_workspace")
        );
    }
}
