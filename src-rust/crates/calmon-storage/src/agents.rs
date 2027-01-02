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
//! | 7 | `PUT /agents/:role/config` | sessão | `agents_list` + `agent_versions` | **migrada sob lease** |
//! | 8 | `PUT /agents/:role/skills` | sessão | `agents_list` + `skills_list` + versões | **migrada sob lease** |
//! | 9 | `DELETE /agents/:role` | sessão | `agents_list` + `agent_versions` + `skills_list` | **migrada sob lease** |
//! | 10 | `GET /agents/:role/versions` | sessão | `agent_versions` | **migrada** (header interno) |
//! | 11 | `POST /agents/:role/rollback` | sessão | `agents_list` + `agent_versions` | adiada (multi-namespace) |
//! | 12 | `GET /agent-routes` | sessão | `agent_routes` (por dono) | **migrada** (header interno) |
//! | 13 | `PUT /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
//! | 14 | `DELETE /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
//! | 15 | `GET /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada** (header interno) |
//! | 16 | `POST /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
//! | 17 | `DELETE /agents/:role/memories/:memoryId` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
//! | 18 | `GET /agents/:role/package` | sessão | `agent_cores` + `agent_references` | **migrada read-only** (sem semear blueprint) |
//! | 19 | `PUT /agents/:role/package` | sessão | `agent_cores` + `agent_references` + workspace + auditoria | **migrada sob lease** |
//! | 20 | `POST /agents/:role/package/restore` | sessão | blueprint + `agent_cores` + referências + workspace + auditoria | **migrada sob lease** |
//! | 21 | `GET /agents/:role/references` | sessão | `agent_references` | **migrada** (SQLite read-only) |
//! | 22 | `GET /agents/:role/references/:referencePath` | sessão | `agent_references` | **migrada** (SQLite read-only) |
//! | 23 | `PUT /agents/:role/references/:referencePath` | sessão | `agent_references` + workspace + auditoria | **migrada sob lease** |
//! | 24 | `DELETE /agents/:role/references/:referencePath` | sessão | `agent_references` + workspace + auditoria | **migrada sob lease** |
//! | 25 | `GET /agents/:role/package/export` | sessão | `agent_cores` + `agent_references` → ZIP | **migrada** (ZIP armazenado montado no Axum) |
//! | 26 | `POST /agents/:role/package/import` | sessão | ZIP + núcleo + referências + workspace + auditoria | **migrada sob lease** |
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
//! Escritas de pacote e referências no runtime Rust usam uma única transação
//! SQLite sob lease, sincronizam o espelho Markdown por diretório staging/rename
//! e registram metadados em `audit_logs`. O SQLite permanece a fonte da verdade.
//! Os demais domínios de catálogo continuam usando os namespaces de estado
//! correspondentes e seus próprios contratos de escrita.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use sha2::{Digest, Sha256};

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

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
struct AgentPackageDirectoryStage {
    target: std::path::PathBuf,
    stage: std::path::PathBuf,
    backup: std::path::PathBuf,
    had_target: bool,
    activated: bool,
}

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
impl AgentPackageDirectoryStage {
    fn activate(&mut self) -> Result<(), StorageError> {
        if self.had_target {
            std::fs::rename(&self.target, &self.backup)
                .map_err(|source| agent_fs_error(&self.target, source))?;
        }
        if let Err(source) = std::fs::rename(&self.stage, &self.target) {
            if self.had_target {
                let _ = std::fs::rename(&self.backup, &self.target);
            }
            return Err(agent_fs_error(&self.target, source));
        }
        self.activated = true;
        Ok(())
    }

    fn rollback(&self) -> Result<(), StorageError> {
        if self.activated {
            if self.target.exists() {
                std::fs::remove_dir_all(&self.target)
                    .map_err(|source| agent_fs_error(&self.target, source))?;
            }
            if self.had_target {
                std::fs::rename(&self.backup, &self.target)
                    .map_err(|source| agent_fs_error(&self.backup, source))?;
            }
        }
        Ok(())
    }

    fn finalize(&self) -> Result<(), StorageError> {
        if self.had_target && self.backup.exists() {
            std::fs::remove_dir_all(&self.backup)
                .map_err(|source| agent_fs_error(&self.backup, source))?;
        }
        Ok(())
    }
}

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
impl Drop for AgentPackageDirectoryStage {
    fn drop(&mut self) {
        if self.stage.exists() {
            let _ = std::fs::remove_dir_all(&self.stage);
        }
    }
}

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn agent_fs_error(path: &Path, source: std::io::Error) -> StorageError {
    StorageError::Io {
        path: path.to_path_buf(),
        source,
    }
}

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn stage_agent_package_directory(
    target: &Path,
    role: &str,
    soul: &str,
    memory: &str,
    skill: &str,
    old_reference_paths: &[String],
    references: &[AgentReference],
) -> Result<AgentPackageDirectoryStage, StorageError> {
    use std::io::Write;
    let role = normalize_agent_role_slug(role);
    let owner_dir = target
        .parent()
        .ok_or_else(|| StorageError::InvalidData("Diretório pai do pacote inválido.".to_owned()))?;
    let workspaces_dir = owner_dir
        .parent()
        .ok_or_else(|| StorageError::InvalidData("Raiz de workspaces inválida.".to_owned()))?;
    std::fs::create_dir_all(workspaces_dir)
        .map_err(|source| agent_fs_error(workspaces_dir, source))?;
    let workspaces_meta = std::fs::symlink_metadata(workspaces_dir)
        .map_err(|source| agent_fs_error(workspaces_dir, source))?;
    if workspaces_meta.file_type().is_symlink() || !workspaces_meta.is_dir() {
        return Err(StorageError::InvalidData(
            "Raiz de workspaces não pode ser link simbólico.".to_owned(),
        ));
    }
    std::fs::create_dir_all(owner_dir).map_err(|source| agent_fs_error(owner_dir, source))?;
    let owner_meta =
        std::fs::symlink_metadata(owner_dir).map_err(|source| agent_fs_error(owner_dir, source))?;
    if owner_meta.file_type().is_symlink() || !owner_meta.is_dir() {
        return Err(StorageError::InvalidData(
            "Diretório do proprietário inválido.".to_owned(),
        ));
    }
    let had_target = match std::fs::symlink_metadata(target) {
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => {
            return Err(StorageError::InvalidData(
                "Diretório do pacote contém link ou tipo de arquivo não permitido.".to_owned(),
            ))
        }
        Ok(_) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(source) => return Err(agent_fs_error(target, source)),
    };
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let stage_path = owner_dir.join(format!(".agent_{role}-stage-{nonce:x}"));
    let backup_path = owner_dir.join(format!(".agent_{role}-backup-{nonce:x}"));
    std::fs::create_dir(&stage_path).map_err(|source| agent_fs_error(&stage_path, source))?;
    if had_target {
        if let Err(error) = copy_agent_directory(target, &stage_path) {
            let _ = std::fs::remove_dir_all(&stage_path);
            return Err(error);
        }
    }
    let write = |relative: &str, content: &str| -> Result<(), StorageError> {
        let path = stage_path.join(relative);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|source| agent_fs_error(parent, source))?;
        }
        let mut file =
            std::fs::File::create(&path).map_err(|source| agent_fs_error(&path, source))?;
        file.write_all(content.as_bytes())
            .map_err(|source| agent_fs_error(&path, source))?;
        file.sync_all()
            .map_err(|source| agent_fs_error(&path, source))?;
        Ok(())
    };
    let result = (|| {
        write("SOUL.md", soul)?;
        write("MEMORY.md", memory)?;
        write("SKILL.md", skill)?;
        let new_paths: std::collections::HashSet<String> =
            references.iter().map(|item| item.path.clone()).collect();
        for old_path in old_reference_paths {
            let Some(normalized) = normalize_reference_path(old_path) else {
                continue;
            };
            if !new_paths.contains(&normalized) {
                let stale = stage_path.join(&normalized);
                match std::fs::symlink_metadata(&stale) {
                    Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
                        return Err(StorageError::InvalidData(
                            "Referência no workspace contém link ou arquivo inválido.".to_owned(),
                        ))
                    }
                    Ok(_) => std::fs::remove_file(&stale)
                        .map_err(|source| agent_fs_error(&stale, source))?,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(source) => return Err(agent_fs_error(&stale, source)),
                }
            }
        }
        for reference in references {
            let path = normalize_reference_path(&reference.path).ok_or_else(|| {
                StorageError::InvalidData("Caminho de referência inválido no pacote.".to_owned())
            })?;
            write(&path, &reference.content_markdown)?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        let _ = std::fs::remove_dir_all(&stage_path);
        return Err(error);
    }
    Ok(AgentPackageDirectoryStage {
        target: target.to_path_buf(),
        stage: stage_path,
        backup: backup_path,
        had_target,
        activated: false,
    })
}

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn copy_agent_directory(source: &Path, target: &Path) -> Result<(), StorageError> {
    for entry in
        std::fs::read_dir(source).map_err(|source_error| agent_fs_error(source, source_error))?
    {
        let entry = entry.map_err(|source_error| agent_fs_error(source, source_error))?;
        let source_path = entry.path();
        let target_path = target.join(entry.file_name());
        let kind = entry
            .file_type()
            .map_err(|source_error| agent_fs_error(&source_path, source_error))?;
        if kind.is_symlink() {
            return Err(StorageError::InvalidData(
                "O workspace do agente contém link simbólico; sincronização bloqueada.".to_owned(),
            ));
        }
        if kind.is_dir() {
            std::fs::create_dir(&target_path)
                .map_err(|source_error| agent_fs_error(&target_path, source_error))?;
            copy_agent_directory(&source_path, &target_path)?;
        } else if kind.is_file() {
            std::fs::copy(&source_path, &target_path)
                .map_err(|source_error| agent_fs_error(&target_path, source_error))?;
        } else {
            return Err(StorageError::InvalidData(
                "O workspace do agente contém arquivo especial não permitido.".to_owned(),
            ));
        }
    }
    Ok(())
}

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn agent_audit_id(owner: &str, role: &str, action: &str, detail: &str) -> String {
    use sha2::{Digest, Sha256};
    let elapsed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let now = elapsed.as_millis();
    let seed = format!(
        "{}:{owner}:{role}:{action}:{detail}:{}",
        elapsed.as_nanos(),
        std::process::id()
    );
    let digest = Sha256::digest(seed.as_bytes());
    format!(
        "aud_{now:x}_{}",
        digest[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

/// `normalizeOwnerUserId`: trim e admin local como dono do legado.
pub fn normalize_owner_user_id(value: &str) -> String {
    let clean = value.trim();
    if clean.is_empty() {
        LEGACY_OWNER_USER_ID.to_owned()
    } else {
        clean.to_owned()
    }
}

/// `deriveAgentWorkspaceSlug`: `agent_<papel normalizado>` (ou `agent_agent`).
fn derive_agent_workspace_slug(agent_role: &str) -> String {
    let safe = normalize_agent_role_slug(agent_role);
    format!("agent_{}", if safe.is_empty() { "agent" } else { &safe })
}

/// `String(value || fallback)` para as colunas TEXT do núcleo.
fn non_empty(value: String, fallback: &str) -> String {
    if value.is_empty() {
        fallback.to_owned()
    } else {
        value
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
    if m.starts_with("auto/") && m.ends_with(":free") {
        return Some("freeai");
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

    /// Usuários ativos do SQLite (donos que recebem pacotes de blueprint).
    pub fn list_active_owner_usernames(&self) -> Result<Vec<String>, StorageError> {
        let mut statement = self
            .conn
            .prepare("SELECT username FROM auth_users WHERE is_active = 1 ORDER BY username")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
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

    /// Cria ou atualiza uma referência do agente sob a transação SQLite.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn upsert_agent_reference(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        raw_path: &str,
        title: &str,
        when_to_load: &str,
        content_markdown: &str,
    ) -> Result<AgentReference, StorageError> {
        let owner = js_slice(&normalize_owner_user_id(owner_user_id), 64);
        let role = normalize_agent_role_slug(agent_role);
        let path = normalize_reference_path(raw_path).ok_or_else(|| {
            StorageError::InvalidData("Caminho de referência inválido.".to_owned())
        })?;
        if content_markdown.len() > MAX_REFERENCE_BYTES as usize {
            return Err(StorageError::InvalidData(
                "Referência excede o limite de 256 KB.".to_owned(),
            ));
        }
        let tx = ImmediateTx::begin(&self.conn)?;
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM agent_references WHERE owner_user_id = ?1 AND agent_role = ?2",
            params![owner, role],
            |row| row.get(0),
        )?;
        let exists: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_references WHERE owner_user_id = ?1 AND agent_role = ?2 AND path = ?3)",
            params![owner, role, path], |row| row.get(0)
        )?;
        if !exists && count >= MAX_REFERENCES_PER_AGENT {
            return Err(StorageError::InvalidData(
                "Limite de 20 referências por agente atingido.".to_owned(),
            ));
        }
        let now = self.now_iso()?;
        let existing = self.conn.query_row(
            "SELECT id, skill_slug, created_at FROM agent_references WHERE owner_user_id = ?1 AND agent_role = ?2 AND path = ?3",
            params![owner, role, path],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
        ).optional()?;
        let (id, skill_slug, created_at) = existing.unwrap_or((
            new_reference_id(&path, self.now_ms()?),
            String::new(),
            now.clone(),
        ));
        let title = js_slice(title.trim(), 200);
        let when_to_load = js_slice(when_to_load.trim(), 500);
        let content_hash = format!("sha256:{}", sha256_hex(content_markdown));
        self.conn.execute(
            "INSERT INTO agent_references (
                id, owner_user_id, agent_role, skill_slug, path, title, when_to_load,
                content_markdown, content_hash, size_bytes, origin, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'user', ?11, ?12)
             ON CONFLICT(owner_user_id, agent_role, path) DO UPDATE SET
                title = excluded.title, when_to_load = excluded.when_to_load,
                content_markdown = excluded.content_markdown, content_hash = excluded.content_hash,
                size_bytes = excluded.size_bytes, origin = excluded.origin, updated_at = excluded.updated_at",
            params![id, owner, role, skill_slug, path, title, when_to_load, content_markdown,
                content_hash, content_markdown.len() as i64, created_at, now]
        )?;
        tx.commit()?;
        self.get_reference(&owner, &role, &path)?.ok_or_else(|| {
            StorageError::InvalidData("Referência salva não pôde ser relida.".to_owned())
        })
    }

    /// Remove referência limitada ao dono e papel autenticados.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn delete_agent_reference(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        raw_path: &str,
    ) -> Result<bool, StorageError> {
        let owner = js_slice(&normalize_owner_user_id(owner_user_id), 64);
        let role = normalize_agent_role_slug(agent_role);
        let Some(path) = normalize_reference_path(raw_path) else {
            return Ok(false);
        };
        let tx = ImmediateTx::begin(&self.conn)?;
        let changed = self.conn.execute(
            "DELETE FROM agent_references WHERE owner_user_id = ?1 AND agent_role = ?2 AND path = ?3",
            params![owner, role, path]
        )?;
        tx.commit()?;
        Ok(changed > 0)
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

    /// Colunas de `agent_cores` na ordem de [`AgentsRepository::hydrate_agent_core`].
    const AGENT_CORE_COLUMNS: &'static str = "owner_user_id, agent_role, workspace_slug, \
        orchestration_mode, max_steps, max_delegation_depth, primary_provider, primary_model, \
        fallback_provider, fallback_model, autonomy_policy, daily_budget_usd, \
        allowed_mcp_servers_json, soul_markdown, memory_markdown, skill_markdown, \
        blueprint_id, blueprint_version, package_hash, customized_at, cron_schedule, \
        pack_id, status, updated_at";

    /// `hydrateAgentCoreRow` de `agentsRepo.ts`: linha → objeto do núcleo.
    fn hydrate_agent_core(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
        let agent_role: String = row.get(1)?;
        let workspace_slug: String = row.get(2)?;
        let orchestration_mode: String = row.get(3)?;
        let max_steps: i64 = row.get(4)?;
        let max_delegation_depth: i64 = row.get(5)?;
        let primary_provider: String = row.get(6)?;
        let primary_model: String = row.get(7)?;
        let fallback_provider: String = row.get(8)?;
        let fallback_model: String = row.get(9)?;
        let autonomy_policy: String = row.get(10)?;
        let daily_budget_usd: Option<f64> = row.get(11)?;
        let allowed_mcp_servers_json: String = row.get(12)?;
        let soul_markdown: String = row.get(13)?;
        let memory_markdown: String = row.get(14)?;
        let skill_markdown: String = row.get(15)?;
        let blueprint_id: Option<String> = row.get(16)?;
        let blueprint_version: i64 = row.get(17)?;
        let package_hash: Option<String> = row.get(18)?;
        let customized_at: Option<String> = row.get(19)?;
        let cron_schedule: Option<String> = row.get(20)?;
        let pack_id: Option<String> = row.get(21)?;
        let status: String = row.get(22)?;
        let updated_at: String = row.get(23)?;

        let allowed_mcp_servers = match serde_json::from_str::<Value>(&allowed_mcp_servers_json) {
            Ok(Value::Array(items)) => items,
            _ => vec![Value::String("mcp_local_workspace".to_owned())],
        };
        let mut out = Map::new();
        out.insert("agent_role".to_owned(), Value::String(agent_role.clone()));
        out.insert(
            "workspace_slug".to_owned(),
            Value::String(if workspace_slug.is_empty() {
                derive_agent_workspace_slug(&agent_role)
            } else {
                workspace_slug
            }),
        );
        out.insert(
            "orchestration_mode".to_owned(),
            Value::String(non_empty(orchestration_mode, "plan_execute_verify")),
        );
        out.insert(
            "max_steps".to_owned(),
            Value::from(if max_steps == 0 { 8 } else { max_steps }),
        );
        out.insert(
            "max_delegation_depth".to_owned(),
            Value::from(if max_delegation_depth == 0 {
                2
            } else {
                max_delegation_depth
            }),
        );
        out.insert(
            "primary_provider".to_owned(),
            Value::String(non_empty(primary_provider, "gemini")),
        );
        out.insert(
            "primary_model".to_owned(),
            Value::String(non_empty(primary_model, "gemini-2.5-flash")),
        );
        out.insert(
            "fallback_provider".to_owned(),
            Value::String(non_empty(fallback_provider, "openai")),
        );
        out.insert(
            "fallback_model".to_owned(),
            Value::String(non_empty(fallback_model, "gpt-4.1-mini")),
        );
        out.insert(
            "autonomy_policy".to_owned(),
            Value::String(non_empty(autonomy_policy, "auto_safe")),
        );
        out.insert(
            "daily_budget_usd".to_owned(),
            Value::from(
                daily_budget_usd
                    .filter(|value| value.is_finite())
                    .unwrap_or(5.0),
            ),
        );
        out.insert(
            "allowed_mcp_servers".to_owned(),
            Value::Array(allowed_mcp_servers),
        );
        out.insert("soul_markdown".to_owned(), Value::String(soul_markdown));
        out.insert("memory_markdown".to_owned(), Value::String(memory_markdown));
        out.insert("skill_markdown".to_owned(), Value::String(skill_markdown));
        out.insert(
            "blueprint_id".to_owned(),
            blueprint_id.map_or(Value::Null, Value::String),
        );
        out.insert(
            "blueprint_version".to_owned(),
            Value::from(blueprint_version.max(0)),
        );
        out.insert(
            "package_hash".to_owned(),
            package_hash.map_or(Value::Null, Value::String),
        );
        out.insert(
            "customized_at".to_owned(),
            customized_at.map_or(Value::Null, Value::String),
        );
        out.insert(
            "cron_schedule".to_owned(),
            cron_schedule.map_or(Value::Null, Value::String),
        );
        out.insert(
            "pack_id".to_owned(),
            pack_id.map_or(Value::Null, Value::String),
        );
        out.insert(
            "status".to_owned(),
            Value::String(if status == "paused" {
                "paused".to_owned()
            } else {
                "active".to_owned()
            }),
        );
        out.insert("updated_at".to_owned(), Value::String(updated_at));
        Ok(Value::Object(out))
    }

    /// `findAgentCore(owner, role)` hidratado: `null` quando o dono ainda não
    /// tem núcleo para o papel (o `getAgentCore` do Node semeia; aqui não há
    /// blueprint para semear e a rota decide o 404).
    pub fn get_agent_core(
        &self,
        owner_user_id: &str,
        agent_role: &str,
    ) -> Result<Value, StorageError> {
        let role = normalize_agent_role_slug(agent_role);
        let sql = format!(
            "SELECT {} FROM agent_cores WHERE owner_user_id = ?1 AND agent_role = ?2",
            Self::AGENT_CORE_COLUMNS
        );
        let row = self
            .conn
            .query_row(&sql, params![owner_user_id, role], Self::hydrate_agent_core)
            .optional()?;
        Ok(row.unwrap_or(Value::Null))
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

    /// `POST /agents/:role/package/import`: núcleo + referências numa transação.
    ///
    /// Primitiva SQLite de baixo nível para fixtures e operações internas.
    /// O router HTTP deve usar `import_agent_package_synced`, que acrescenta
    /// espelho do workspace e auditoria na mesma operação compensável.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn import_agent_package(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        soul_markdown: &str,
        memory_markdown: &str,
        skill_markdown: &str,
        references: &[Value],
    ) -> Result<Value, StorageError> {
        let owner = normalize_owner_user_id(owner_user_id);
        let role = normalize_agent_role_slug(agent_role);
        let tx = ImmediateTx::begin(&self.conn)?;
        let result = self.import_agent_package_inner(
            &owner,
            &role,
            soul_markdown,
            memory_markdown,
            skill_markdown,
            references,
        )?;
        tx.commit()?;
        Ok(result)
    }

    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn import_agent_package_inner(
        &self,
        owner: &str,
        role: &str,
        soul_markdown: &str,
        memory_markdown: &str,
        skill_markdown: &str,
        references: &[Value],
    ) -> Result<Value, StorageError> {
        if references.len() > MAX_REFERENCES_PER_AGENT as usize {
            return Err(StorageError::InvalidData(
                "Limite de 20 referências por agente atingido.".to_owned(),
            ));
        }
        let mut seen_paths = std::collections::HashSet::new();
        let mut total_reference_bytes = 0usize;
        for reference in references {
            let raw_path = reference.get("path").and_then(Value::as_str).unwrap_or("");
            let path = normalize_reference_path(raw_path).ok_or_else(|| {
                StorageError::InvalidData("Caminho de referência inválido.".to_owned())
            })?;
            if !seen_paths.insert(path) {
                return Err(StorageError::InvalidData(
                    "O pacote contém caminhos de referência duplicados.".to_owned(),
                ));
            }
            let content = reference
                .get("content_markdown")
                .and_then(Value::as_str)
                .unwrap_or("");
            if content.len() > MAX_REFERENCE_BYTES as usize {
                return Err(StorageError::InvalidData(
                    "Referência excede o limite de 256 KB.".to_owned(),
                ));
            }
            total_reference_bytes = total_reference_bytes.saturating_add(content.len());
            if total_reference_bytes > 4 * 1024 * 1024 {
                return Err(StorageError::InvalidData(
                    "Referências excedem o limite total de 4 MB.".to_owned(),
                ));
            }
        }
        let now = self.now_iso()?;
        let existing = self.get_agent_core(owner, role)?;
        let package_hash =
            compute_agent_package_hash(soul_markdown, memory_markdown, skill_markdown);

        if existing.is_null() {
            self.conn.execute(
                "INSERT INTO agent_cores
                    (owner_user_id, agent_role, workspace_slug, soul_markdown,
                     memory_markdown, skill_markdown, package_hash, customized_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    owner,
                    role,
                    derive_agent_workspace_slug(role),
                    soul_markdown,
                    memory_markdown,
                    skill_markdown,
                    package_hash,
                    now,
                    now
                ],
            )?;
        } else {
            let current = |key: &str| existing.get(key).and_then(Value::as_str).unwrap_or("");
            let package_changed = current("soul_markdown") != soul_markdown
                || current("memory_markdown") != memory_markdown
                || current("skill_markdown") != skill_markdown;
            let customized_at: Option<String> = if package_changed {
                Some(now.clone())
            } else {
                existing
                    .get("customized_at")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            };
            self.conn.execute(
                "UPDATE agent_cores SET soul_markdown = ?1, memory_markdown = ?2,
                    skill_markdown = ?3, package_hash = ?4, customized_at = ?5,
                    updated_at = ?6
                 WHERE owner_user_id = ?7 AND agent_role = ?8",
                params![
                    soul_markdown,
                    memory_markdown,
                    skill_markdown,
                    package_hash,
                    customized_at,
                    now,
                    owner,
                    role
                ],
            )?;
        }

        self.replace_agent_references(owner, role, references, &now)?;
        self.get_agent_core(owner, role)
    }

    /// Atualiza SQLite, espelho Markdown e auditoria numa operação compensável.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn import_agent_package_synced(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        soul_markdown: &str,
        memory_markdown: &str,
        skill_markdown: &str,
        references: &[Value],
        workspace_dir: &Path,
        blueprint: Option<(&str, i64, bool)>,
        actor: &str,
        audit_action: &str,
        audit_detail: &str,
    ) -> Result<Value, StorageError> {
        let owner = js_slice(&normalize_owner_user_id(owner_user_id), 64);
        let role = normalize_agent_role_slug(agent_role);
        let previous_references = self.list_references(&owner, &role)?;
        let tx = ImmediateTx::begin(&self.conn)?;
        let core = self.import_agent_package_inner(
            &owner,
            &role,
            soul_markdown,
            memory_markdown,
            skill_markdown,
            references,
        )?;
        if let Some((blueprint_id, version, customized)) = blueprint {
            let now = self.now_iso()?;
            self.conn.execute(
                "UPDATE agent_cores SET blueprint_id = ?1, blueprint_version = ?2, package_hash = ?3, customized_at = ?4, updated_at = ?5 WHERE owner_user_id = ?6 AND agent_role = ?7",
                params![
                    blueprint_id, version,
                    compute_agent_package_hash(soul_markdown, memory_markdown, skill_markdown),
                    if customized { Some(now.clone()) } else { None },
                    now, owner, role
                ],
            )?;
        }
        let current_references = self.list_references(&owner, &role)?;
        let old_paths: Vec<String> = previous_references
            .iter()
            .map(|item| item.path.clone())
            .collect();
        let stage = stage_agent_package_directory(
            workspace_dir,
            &role,
            soul_markdown,
            memory_markdown,
            skill_markdown,
            &old_paths,
            &current_references,
        )?;
        let audit_id = agent_audit_id(&owner, &role, audit_action, audit_detail);
        self.conn.execute(
            "INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![audit_id, audit_action, if actor.is_empty() { "system" } else { actor },
                format!("agents/{role}"), audit_detail, self.now_iso()?],
        )?;
        let mut stage = stage;
        if let Err(error) = stage.activate() {
            return Err(error);
        }
        if let Err(error) = tx.commit() {
            stage.rollback()?;
            return Err(error);
        }
        stage.finalize()?;
        self.get_agent_core(&owner, &role)
            .map(|value| if value.is_null() { core } else { value })
    }

    /// Substitui as referências do dono+papel pelas importadas (UPSERT do Node).
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn replace_agent_references(
        &self,
        owner: &str,
        role: &str,
        references: &[Value],
        now: &str,
    ) -> Result<(), StorageError> {
        let mut statement = self.conn.prepare(
            "SELECT path FROM agent_references WHERE owner_user_id = ?1 AND agent_role = ?2",
        )?;
        let existing_paths: Vec<String> = statement
            .query_map(params![owner, role], |row| row.get::<_, String>(0))?
            .collect::<Result<_, _>>()?;
        drop(statement);

        let imported: std::collections::HashSet<String> = references
            .iter()
            .filter_map(|reference| reference.get("path").and_then(Value::as_str))
            .filter_map(normalize_reference_path)
            .collect();
        for path in existing_paths {
            if !imported.contains(&path) {
                self.conn.execute(
                    "DELETE FROM agent_references
                     WHERE owner_user_id = ?1 AND agent_role = ?2 AND path = ?3",
                    params![owner, role, path],
                )?;
            }
        }

        for reference in references {
            let raw_path = reference.get("path").and_then(Value::as_str).unwrap_or("");
            // O router já valida; caminho inválido aqui seria bug e é ignorado.
            let Some(path) = normalize_reference_path(raw_path) else {
                continue;
            };
            let content = reference
                .get("content_markdown")
                .and_then(Value::as_str)
                .unwrap_or("");
            let title = js_slice(
                reference.get("title").and_then(Value::as_str).unwrap_or(""),
                200,
            );
            let when_to_load = js_slice(
                reference
                    .get("when_to_load")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                500,
            );
            let existing = self
                .conn
                .query_row(
                    "SELECT id, skill_slug FROM agent_references
                     WHERE owner_user_id = ?1 AND agent_role = ?2 AND path = ?3",
                    params![owner, role, path],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?;
            let (id, skill_slug) = match existing {
                Some((id, skill_slug)) => (id, skill_slug),
                None => (new_reference_id(&path, self.now_ms()?), String::new()),
            };
            let content_hash = format!("sha256:{}", sha256_hex(content));
            self.conn.execute(
                "INSERT INTO agent_references (
                    id, owner_user_id, agent_role, skill_slug, path, title, when_to_load,
                    content_markdown, content_hash, size_bytes, origin, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'user', ?11, ?11)
                 ON CONFLICT(owner_user_id, agent_role, path) DO UPDATE SET
                    skill_slug = excluded.skill_slug,
                    title = excluded.title,
                    when_to_load = excluded.when_to_load,
                    content_markdown = excluded.content_markdown,
                    content_hash = excluded.content_hash,
                    size_bytes = excluded.size_bytes,
                    updated_at = excluded.updated_at",
                params![
                    id,
                    owner,
                    role,
                    skill_slug,
                    path,
                    title,
                    when_to_load,
                    content,
                    content_hash,
                    content.len() as i64,
                    now
                ],
            )?;
        }
        Ok(())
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

/// SHA-256 hexadecimal (mesmo hash do `sha256Hex` do Node).
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn sha256_hex(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `computeAgentPackageHash`: SHA-256 de SOUL + MEMORY + SKILL normalizados.
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn compute_agent_package_hash(soul: &str, memory: &str, skill: &str) -> String {
    let normalize = |value: &str| {
        crate::chat::js_trim(&value.replace("\r\n", "\n").replace('\r', "\n")).to_owned()
    };
    sha256_hex(&format!(
        "{}\n---\n{}\n---\n{}",
        normalize(soul),
        normalize(memory),
        normalize(skill)
    ))
}

/// `Number(value).toString(36)` para o id das referências.
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn base36(mut value: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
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

/// Id opaco de referência no formato do Node (`ref_<base36>_<6 hex>`).
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn new_reference_id(path: &str, now_ms: i64) -> String {
    let suffix = sha256_hex(&format!("{path}:{now_ms}"));
    format!("ref_{}_{}", base36(now_ms.max(0) as u64), &suffix[..6])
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
    fn sincronizacao_de_pacote_preserva_arquivos_desconhecidos_e_rollback() {
        let dir = tempfile::tempdir().unwrap();
        let owner_dir = dir.path().join("workspaces/u_0123456789ab");
        let target = owner_dir.join("agent_tutor");
        std::fs::create_dir_all(target.join("references")).unwrap();
        std::fs::write(target.join("SOUL.md"), "soul antigo").unwrap();
        std::fs::write(target.join("references/a.md"), "referência antiga").unwrap();
        std::fs::write(target.join("nota-local.txt"), "preservar").unwrap();
        let reference = AgentReference {
            path: "references/b.md".to_owned(),
            title: "B".to_owned(),
            when_to_load: "quando".to_owned(),
            size_bytes: 8,
            content_hash: "sha256:test".to_owned(),
            updated_at: "2026-01-01T00:00:00.000Z".to_owned(),
            content_markdown: "conteúdo B".to_owned(),
        };
        let mut stage = stage_agent_package_directory(
            &target,
            "tutor",
            "soul novo",
            "memory novo",
            "skill novo",
            &["references/a.md".to_owned()],
            &[reference],
        )
        .unwrap();
        stage.activate().unwrap();
        assert_eq!(
            std::fs::read_to_string(target.join("SOUL.md")).unwrap(),
            "soul novo"
        );
        assert_eq!(
            std::fs::read_to_string(target.join("references/b.md")).unwrap(),
            "conteúdo B"
        );
        assert!(!target.join("references/a.md").exists());
        assert_eq!(
            std::fs::read_to_string(target.join("nota-local.txt")).unwrap(),
            "preservar"
        );
        stage.rollback().unwrap();
        assert_eq!(
            std::fs::read_to_string(target.join("SOUL.md")).unwrap(),
            "soul antigo"
        );
        assert_eq!(
            std::fs::read_to_string(target.join("references/a.md")).unwrap(),
            "referência antiga"
        );
        assert!(!target.join("references/b.md").exists());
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
