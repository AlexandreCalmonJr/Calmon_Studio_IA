//! Store de memória isolada por perfil de agente
//! (`server/brain/workspaceMemoryStore.ts`, classe `WorkspaceMemoryStore`).
//!
//! Cada perfil (`slug`) tem um diretório confinado próprio,
//! `<workspaces_root>/<slug>/`, contendo:
//!
//! - `state.db`: SQLite em WAL com FTS5, `memory_entries`,
//!   `markdown_memory_files`, `memory_chunks` e `memory_embeddings` (BLOB de
//!   `Float32` little-endian);
//! - `SOUL.md`, `MEMORY.md` e `USER.md`: documentos Markdown editáveis.
//!
//! O caminho entra sempre por parâmetro (não há estado global), e toda
//! resolução de caminho valida o confinamento no diretório do perfil.
//!
//! ## Cadeia portada
//!
//! | Operação Rust | Método Node |
//! |---|---|
//! | [`WorkspaceMemoryStore::open`] | `new WorkspaceMemoryStore(...)` |
//! | [`WorkspaceMemoryStore::get_markdown_files`] | `getMarkdownFiles` |
//! | [`WorkspaceMemoryStore::save_markdown_file`] | `saveMarkdownFile` |
//! | [`WorkspaceMemoryStore::list_memory_entries`] | `listMemoryEntries` |
//! | [`WorkspaceMemoryStore::add_memory_entry`] | `addMemoryEntry` |
//! | [`WorkspaceMemoryStore::delete_memory_entry`] | `deleteMemoryEntry` |
//! | [`WorkspaceMemoryStore::replace_chunks_for_source`] | `replaceChunksForSource` |
//! | [`WorkspaceMemoryStore::get_index_stats`] | `getIndexStats` |
//! | [`WorkspaceMemoryStore::get_table_stats`] | `getTableStats` |
//! | [`WorkspaceMemoryStore::close`] | `close` |
//!
//! O DDL é o mesmo `WORKSPACE_SQLITE_DDL` de `server/brain/models.ts`
//! ([`WORKSPACE_SQLITE_DDL`]) e as tabelas contadas por `getTableStats` são as
//! mesmas `WORKSPACE_SQLITE_TABLES` ([`WORKSPACE_SQLITE_TABLES`]).
//!
//! ## Diferenças declaradas
//!
//! - A abertura gravável ([`WorkspaceMemoryStore::open`]) só existe em
//!   `cfg(test)`, na feature `test-writable` ou na feature `writer`, como os
//!   demais repositórios do crate: o runtime padrão continua READ-ONLY. O
//!   `state.db` do workspace é um banco separado do `brain.db` compartilhado,
//!   mas segue o mesmo protocolo de escritor único (ADR-008).
//! - Erros são tipados em [`WorkspaceMemoryError`] em vez do `Error` genérico
//!   do Node; as mensagens de validação visíveis são idênticas.
//! - `MemoryFilename`, `MemoryScope` e `SourceType` são enums Rust: a
//!   validação de nome de arquivo do Node vira [`MemoryFilename::parse`].
//! - O id de entrada de memória usa sufixo hex de 16 dígitos derivado de
//!   SHA-256 (nanossegundos + contador + pid), em vez de
//!   `crypto.randomBytes(8)`; o id continua opaco e único na prática.
//! - `now`/`id` opcionais em [`AddMemoryEntryInput`] e
//!   [`WorkspaceMemoryStore::save_markdown_file_at`] permitem testes
//!   determinísticos; o Node não expõe essa injeção.
//! - `normalize('NFD')` é aproximado pela tabela [`crate::workflows`]
//!   `fold_diacritics` (sem `unicode-normalization` no workspace), a mesma
//!   aproximação já declarada no domínio workflows.
//! - [`WorkspaceMemoryStore::close`] é idempotente; usar o store depois
//!   retorna [`WorkspaceMemoryError::Closed`] (o Node lança "database is
//!   closed").
//! - Vetores trafegam como `Vec<f64>` (o `number` do JS) e são gravados como
//!   `Float32` little-endian, exatamente como `floatVectorToBlob`.

// O módulo ainda não é re-exportado por `lib.rs` (fora do escopo desta
// fatia); sem isso, toda a API geraria `dead_code` no build padrão.
#![allow(dead_code)]

use std::fmt;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::chat::js_trim;
use crate::workflows::{fold_diacritics, js_len, js_slice};
use crate::write_support::ImmediateTx;

/// Nome do banco SQLite de cada perfil.
pub const DB_FILENAME: &str = "state.db";

/// Dimensão default do vetor de fallback (`buildFallbackVector(text, dim = 128)`).
pub const DEFAULT_VECTOR_DIM: usize = 128;

/// Corte de `saveMarkdownFile` (`String(content || '').slice(0, 120_000)`).
pub const MAX_MARKDOWN_CHARS: usize = 120_000;

/// Nome default do assistente no seed (`options.assistantName || 'Calmon IA'`).
pub const DEFAULT_ASSISTANT_NAME: &str = "Calmon IA";

/// Modelo default dos embeddings (`'local-hash-128'`).
pub const DEFAULT_EMBEDDING_MODEL: &str = "local-hash-128";

/// Tabelas contadas por `getTableStats` (`WORKSPACE_SQLITE_TABLES`).
pub const WORKSPACE_SQLITE_TABLES: [&str; 4] = [
    "memory_entries",
    "markdown_memory_files",
    "memory_chunks",
    "memory_embeddings",
];

/// DDL do SQLite de cada perfil (`WORKSPACE_SQLITE_DDL` de `models.ts`).
///
/// Idempotente (`IF NOT EXISTS`): é executado a cada abertura, como no Node.

/// Migra os bancos de workspace existentes sob o lease global do diretório
/// de dados. Schema v1 é aditivo (CREATE IF NOT EXISTS); bancos desconhecidos
/// ou versões futuras são recusados sem alteração.
#[cfg(any(test, feature = "writer"))]
pub(crate) fn migrate_workspace_databases(
    workspaces_root: &Path,
    backups_root: &Path,
) -> Result<Vec<PathBuf>, crate::StorageError> {
    use rusqlite::OpenFlags;
    use std::time::{SystemTime, UNIX_EPOCH};

    if !workspaces_root.is_dir() {
        return Ok(Vec::new());
    }
    let mut migrated = Vec::new();
    let entries = fs::read_dir(workspaces_root).map_err(|source| crate::StorageError::Io {
        path: workspaces_root.to_path_buf(),
        source,
    })?;
    for entry in entries {
        let entry = entry.map_err(|source| crate::StorageError::Io {
            path: workspaces_root.to_path_buf(),
            source,
        })?;
        let file_type = entry
            .file_type()
            .map_err(|source| crate::StorageError::Io {
                path: entry.path(),
                source,
            })?;
        if !file_type.is_dir() {
            continue;
        }
        let db_path = entry.path().join(DB_FILENAME);
        if !db_path.is_file() {
            continue;
        }

        let mut conn = Connection::open_with_flags(
            &db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version > 1 {
            return Err(crate::StorageError::InvalidPath(format!(
                "Workspace {} usa schema v{version}, mais novo que o suportado (v1).",
                db_path.display()
            )));
        }
        let table_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get(0),
        )?;
        let complete_before = workspace_schema_is_complete(&conn)?;
        if version == 1 {
            if !complete_before {
                return Err(crate::StorageError::InvalidPath(format!(
                    "Workspace {} declara schema v1, mas faltam tabelas/índices; backup e reparo manual necessários.",
                    db_path.display()
                )));
            }
            continue;
        }

        if table_count > 0 {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let slug: String = entry
                .file_name()
                .to_string_lossy()
                .chars()
                .map(|ch| {
                    if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                        ch
                    } else {
                        '_'
                    }
                })
                .collect();
            let backup_dir = backups_root.join("workspaces");
            fs::create_dir_all(&backup_dir).map_err(|source| crate::StorageError::Io {
                path: backup_dir.clone(),
                source,
            })?;
            let backup_path =
                backup_dir.join(format!("{}-pre-v1-{stamp}-{}.db", slug, std::process::id()));
            crate::backup_verified(&conn, &backup_path)?;
        }

        conn.execute_batch(WORKSPACE_SQLITE_PRAGMAS)?;
        let tx = conn.transaction()?;
        tx.execute_batch(WORKSPACE_SQLITE_SCHEMA_DDL)?;
        if !workspace_schema_is_complete(&tx)? {
            return Err(crate::StorageError::InvalidPath(format!(
                "Workspace {} não corresponde ao schema v1 após migração; backup preservado.",
                db_path.display()
            )));
        }
        tx.pragma_update(None, "user_version", 1)?;
        tx.commit()?;
        migrated.push(db_path);
    }
    Ok(migrated)
}

fn workspace_schema_is_complete(db: &Connection) -> Result<bool, rusqlite::Error> {
    let required: &[(&str, &[&str])] = &[
        (
            "memory_entries",
            &[
                "id",
                "workspace_slug",
                "scope",
                "title",
                "content",
                "source",
                "tags_json",
                "confidence",
                "created_at",
                "updated_at",
            ],
        ),
        (
            "markdown_memory_files",
            &[
                "workspace_slug",
                "filename",
                "content_hash",
                "size_bytes",
                "synced_at",
            ],
        ),
        (
            "memory_chunks",
            &[
                "chunk_id",
                "workspace_slug",
                "source_type",
                "source_ref",
                "heading",
                "content",
                "content_hash",
                "token_estimate",
                "updated_at",
            ],
        ),
        (
            "memory_embeddings",
            &[
                "chunk_id",
                "model",
                "dimensions",
                "vector_blob",
                "content_hash",
                "updated_at",
            ],
        ),
    ];
    for (table, columns) in required {
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [table],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(false);
        }
        let sql = format!("PRAGMA table_info(\"{}\")", table);
        let mut statement = db.prepare(&sql)?;
        let names = statement
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<Result<std::collections::HashSet<_>, _>>()?;
        if !columns.iter().all(|column| names.contains(*column)) {
            return Ok(false);
        }
    }
    for object in [
        "memory_chunks_fts",
        "idx_memory_entries_scope",
        "idx_memory_chunks_source",
    ] {
        let kind = if object.ends_with("_fts") {
            "table"
        } else {
            "index"
        };
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type=?1 AND name=?2)",
            rusqlite::params![kind, object],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(false);
        }
    }
    let fts_sql: Option<String> = db
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='memory_chunks_fts'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if !fts_sql
        .as_deref()
        .is_some_and(|sql| sql.to_ascii_lowercase().contains("using fts5"))
    {
        return Ok(false);
    }
    let mut fts_info = db.prepare("PRAGMA table_info(\"memory_chunks_fts\")")?;
    let fts_columns = fts_info
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<std::collections::HashSet<_>, _>>()?;
    if ![
        "chunk_id",
        "workspace_slug",
        "source_ref",
        "heading",
        "content",
    ]
    .iter()
    .all(|column| fts_columns.contains(*column))
    {
        return Ok(false);
    }
    for (index, expected) in [
        (
            "idx_memory_entries_scope",
            &["workspace_slug", "scope", "updated_at"][..],
        ),
        (
            "idx_memory_chunks_source",
            &["workspace_slug", "source_type", "source_ref"][..],
        ),
    ] {
        let sql = format!("PRAGMA index_info(\"{}\")", index);
        let mut info = db.prepare(&sql)?;
        let columns = info
            .query_map([], |row| row.get::<_, String>(2))?
            .collect::<Result<Vec<_>, _>>()?;
        let actual = columns.iter().map(String::as_str).collect::<Vec<_>>();
        if actual.as_slice() != expected {
            return Ok(false);
        }
    }
    Ok(true)
}

pub const WORKSPACE_SQLITE_PRAGMAS: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA cache_size = -64000;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 268435456;
PRAGMA journal_size_limit = 67108864;
PRAGMA wal_autocheckpoint = 1000;
"#;

/// DDL transacional das tabelas, FTS5 e índices do workspace.
macro_rules! workspace_schema_sql {
    () => {
        r#"
CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('memory', 'user')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  tags_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0.9,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS markdown_memory_files (
  workspace_slug TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (workspace_slug, filename)
);

CREATE TABLE IF NOT EXISTS memory_chunks (
  chunk_id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_chunks_fts USING fts5(
  chunk_id UNINDEXED,
  workspace_slug UNINDEXED,
  source_ref,
  heading,
  content,
  tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS memory_embeddings (
  chunk_id TEXT PRIMARY KEY REFERENCES memory_chunks(chunk_id) ON DELETE CASCADE,
  model TEXT NOT NULL DEFAULT 'local-hash-128',
  dimensions INTEGER NOT NULL DEFAULT 128,
  vector_blob BLOB NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_entries_scope ON memory_entries(workspace_slug, scope, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_chunks_source ON memory_chunks(workspace_slug, source_type, source_ref);

"#
    };
}

/// Schema sem PRAGMAs, executado dentro de transação.
pub const WORKSPACE_SQLITE_SCHEMA_DDL: &str = workspace_schema_sql!();

/// Contrato legado completo: PRAGMAs + schema, mantido para consumidores existentes.
pub const WORKSPACE_SQLITE_DDL: &str = concat!(
    r#"PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA cache_size = -64000;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 268435456;
PRAGMA journal_size_limit = 67108864;
PRAGMA wal_autocheckpoint = 1000;
"#,
    workspace_schema_sql!()
);

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

/// Erro do store de memória do workspace: validação do domínio, caminho fora do
/// confinamento, store fechado ou falha do SQLite/arquivos.
#[derive(Debug, thiserror::Error)]
pub enum WorkspaceMemoryError {
    /// Mesma mensagem lançada por `saveMarkdownFile` no Node.
    #[error("Arquivo Markdown não permitido. Use SOUL.md, MEMORY.md ou USER.md.")]
    MarkdownNotAllowed,
    /// Mesma mensagem lançada por `addMemoryEntry` no Node.
    #[error("Informe título (mín. 2 caracteres) e conteúdo para salvar o fato na memória.")]
    InvalidEntry,
    /// Mesma mensagem de `resolveConfinedPath` no Node.
    #[error("Caminho fora do diretório confinado do Cérebro.")]
    PathOutsideWorkspace,
    /// Uso do store depois de `close()` (o Node lança "database is closed").
    #[error("Store de memória do workspace já foi fechado.")]
    Closed,
    /// Falha do driver síncrono local (`rusqlite`).
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    /// Falha de I/O em arquivo do workspace.
    #[error("Falha de I/O em {path}: {source}")]
    Io {
        /// Caminho do arquivo afetado.
        path: PathBuf,
        /// Erro original.
        #[source]
        source: io::Error,
    },
    /// Falha do acesso compartilhado ao SQLite.
    #[error(transparent)]
    Storage(#[from] crate::StorageError),
}

/// Resultado das operações do store de memória do workspace.
pub type WorkspaceMemoryResult<T> = Result<T, WorkspaceMemoryError>;

// ---------------------------------------------------------------------------
// Enums do contrato
// ---------------------------------------------------------------------------

/// `MemoryFilename`: nomes permitidos de documentos Markdown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
pub enum MemoryFilename {
    /// `SOUL.md`
    #[serde(rename = "SOUL.md")]
    Soul,
    /// `MEMORY.md`
    #[serde(rename = "MEMORY.md")]
    Memory,
    /// `USER.md`
    #[serde(rename = "USER.md")]
    User,
}

impl MemoryFilename {
    /// `ALLOWED_MEMORY_FILENAMES` na ordem do Node.
    pub const ALL: [MemoryFilename; 3] = [Self::Soul, Self::Memory, Self::User];

    /// Nome do arquivo em disco.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Soul => "SOUL.md",
            Self::Memory => "MEMORY.md",
            Self::User => "USER.md",
        }
    }

    /// Validação de `saveMarkdownFile` (o Node lança para nome não permitido).
    pub fn parse(raw: &str) -> WorkspaceMemoryResult<Self> {
        match raw {
            "SOUL.md" => Ok(Self::Soul),
            "MEMORY.md" => Ok(Self::Memory),
            "USER.md" => Ok(Self::User),
            _ => Err(WorkspaceMemoryError::MarkdownNotAllowed),
        }
    }
}

impl fmt::Display for MemoryFilename {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// `MemoryScope`: escopo de uma entrada de memória.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MemoryScope {
    /// `memory` (default do Node em `addMemoryEntry`).
    #[default]
    Memory,
    /// `user`.
    User,
}

impl MemoryScope {
    /// Valor persistido em `memory_entries.scope`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Memory => "memory",
            Self::User => "user",
        }
    }

    /// `r.scope === 'user' ? 'user' : 'memory'` (qualquer outro valor vira `memory`).
    pub fn from_db(raw: &str) -> Self {
        if raw == "user" {
            Self::User
        } else {
            Self::Memory
        }
    }
}

/// `source_type` de `memory_chunks`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceType {
    /// Documento Markdown do perfil.
    Markdown,
    /// Entrada de `memory_entries`.
    MemoryEntry,
    /// Documento de conhecimento.
    Knowledge,
}

impl SourceType {
    /// Valor persistido em `memory_chunks.source_type`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Markdown => "markdown",
            Self::MemoryEntry => "memory_entry",
            Self::Knowledge => "knowledge",
        }
    }
}

// ---------------------------------------------------------------------------
// Modelos
// ---------------------------------------------------------------------------

/// `MarkdownMemoryFileModel`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MarkdownMemoryFile {
    /// Slug do perfil.
    pub workspace_slug: String,
    /// Arquivo (`SOUL.md`, `MEMORY.md` ou `USER.md`).
    pub filename: MemoryFilename,
    /// Conteúdo em disco.
    pub content: String,
    /// SHA-256 em hex, primeiros 24 caracteres.
    pub content_hash: String,
    /// Tamanho em bytes UTF-8.
    pub size_bytes: i64,
    /// Última sincronização com `markdown_memory_files`.
    pub synced_at: String,
}

/// `MemoryEntryModel`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MemoryEntry {
    /// Id (`mem_<base36>_<hex>`).
    pub id: String,
    /// Slug do perfil.
    pub workspace_slug: String,
    /// Escopo.
    pub scope: MemoryScope,
    /// Título (até 120 unidades UTF-16).
    pub title: String,
    /// Conteúdo (até 4000 unidades UTF-16).
    pub content: String,
    /// Origem (`manual` por default).
    pub source: String,
    /// Tags normalizadas.
    pub tags: Vec<String>,
    /// Confiança em `[0.1, 1]`.
    pub confidence: f64,
    /// Criação (ISO).
    pub created_at: String,
    /// Atualização (ISO).
    pub updated_at: String,
}

/// `SqliteTableStats`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SqliteTableStats {
    /// Nome prefixado (`workspace.<tabela>`).
    pub table: String,
    /// Linhas da tabela.
    pub rows: i64,
}

/// Retorno de `getIndexStats`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IndexStats {
    /// Caminho absoluto do `state.db`.
    pub db_path: String,
    /// Tamanho do arquivo principal em bytes (WAL não incluído, como no Node).
    pub db_size_bytes: i64,
    /// Linhas de `memory_chunks` do perfil.
    pub chunks: i64,
    /// Embeddings ligados a chunks do perfil.
    pub embeddings: i64,
    /// Entradas de escopo `memory`.
    pub entries_memory: i64,
    /// Entradas de escopo `user`.
    pub entries_user: i64,
    /// Linhas de `markdown_memory_files` do perfil.
    pub markdown_files: i64,
}

/// `ChunkInsertInput`: chunk + vetor opcional para `replaceChunksForSource`.
#[derive(Debug, Clone, Default)]
pub struct ChunkInsertInput {
    /// Cabeçalho (vazio cai para `source_ref`; cortado em 120 unidades).
    pub heading: String,
    /// Corpo (sofre `trim`; vazio é ignorado).
    pub content: String,
    /// Hash do conteúdo (vazio cai para `sha256Short(cleanBody)`).
    pub content_hash: String,
    /// Estimativa de tokens (0 cai para `ceil(length/4)`; mínimo 1).
    pub token_estimate: i64,
    /// Vetor já calculado (vazio cai para [`build_fallback_vector`]).
    pub vector: Vec<f64>,
    /// Modelo do embedding (vazio cai para `local-hash-128`).
    pub model: Option<String>,
}

/// Entrada de `addMemoryEntry`.
#[derive(Debug, Clone, Default)]
pub struct AddMemoryEntryInput {
    /// Escopo (default `memory`).
    pub scope: MemoryScope,
    /// Título (trim + corte de 120 unidades; mínimo 2).
    pub title: String,
    /// Conteúdo (trim + corte de 4000 unidades; mínimo 4).
    pub content: String,
    /// Origem (default `manual`, corte de 48).
    pub source: Option<String>,
    /// Tags (trim, lowercase, corte de 32, no máximo 8).
    pub tags: Vec<String>,
    /// Confiança (default 0.92, clamp `[0.1, 1]`).
    pub confidence: Option<f64>,
    /// Vetor do chunk indexado (vazio cai para o fallback).
    pub vector: Vec<f64>,
    /// Modelo do embedding.
    pub model: Option<String>,
    /// Extensão de teste: id fixo (o Node sempre gera).
    pub id: Option<String>,
    /// Extensão de teste: timestamp ISO fixo (o Node usa `nowIso()`).
    pub now: Option<String>,
}

// ---------------------------------------------------------------------------
// Helpers JS
// ---------------------------------------------------------------------------

/// `sha256Short(text)`: SHA-256 em hex, primeiros 24 caracteres.
pub fn sha256_short(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    hex_lower(&digest[..12])
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// `sanitizeWorkspaceSlug(raw)`.
///
/// `String(raw || '')` → lowercase → NFD sem marcas → runs fora de
/// `[a-z0-9_-]` viram `-` → trim de `-_` → `slice(0, 36)` → `default` se vazio.
pub fn sanitize_workspace_slug(raw: &str) -> String {
    let lowered = raw.to_lowercase();
    let folded = fold_diacritics(&lowered);
    let mut filtered = String::with_capacity(folded.len());
    let mut pending_dash = false;
    for character in folded.chars() {
        if character.is_ascii_lowercase()
            || character.is_ascii_digit()
            || character == '_'
            || character == '-'
        {
            if pending_dash {
                filtered.push('-');
                pending_dash = false;
            }
            filtered.push(character);
        } else {
            pending_dash = true;
        }
    }
    let trimmed = filtered.trim_matches(['-', '_']);
    let sliced = js_slice(trimmed, 36);
    if sliced.is_empty() {
        "default".to_owned()
    } else {
        sliced
    }
}

/// `resolveConfinedPath(baseDir, ...segments)`: resolução absoluta lexical
/// (como `path.resolve`) e recusa de qualquer alvo fora de `baseDir`.
pub fn resolve_confined_path(
    base_dir: impl AsRef<Path>,
    segments: &[&str],
) -> WorkspaceMemoryResult<PathBuf> {
    let base = normalize_lexically(&absolute(base_dir.as_ref()));
    let mut target = base.clone();
    for segment in segments {
        if segment.is_empty() {
            continue;
        }
        target.push(segment);
    }
    let target = normalize_lexically(&target);
    if target != base && !target.starts_with(&base) {
        return Err(WorkspaceMemoryError::PathOutsideWorkspace);
    }
    Ok(target)
}

fn absolute(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

/// Colapsa `.`/`..` sem tocar no disco (o alvo pode não existir).
fn normalize_lexically(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Prefix(_) | Component::RootDir | Component::Normal(_) => {
                out.push(component.as_os_str());
            }
        }
    }
    out
}

/// `floatVectorToBlob(vec)`: `Float32Array` little-endian em bytes.
///
/// `Number(value || 0)` do JS: `NaN` e zeros (inclusive `-0`) viram `+0`.
pub fn float_vector_to_blob(vector: &[f64]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vector.len() * 4);
    for value in vector {
        let value = if value.is_nan() || *value == 0.0 {
            0.0
        } else {
            *value
        };
        out.extend_from_slice(&(value as f32).to_le_bytes());
    }
    out
}

/// `buildFallbackVector(text, dim = 128)`: hash determinístico normalizado.
///
/// Tokens (>= 2 unidades UTF-16) recebem `±1` na posição
/// `readUInt32LE(sha256(tok)) % dim`, com sinal do bit 0 do quinto byte; o
/// vetor final é normalizado quando a norma passa de `1e-9`.
pub fn build_fallback_vector(text: &str, dim: usize) -> Vec<f64> {
    let mut vector = vec![0.0_f64; dim];
    if dim == 0 {
        return vector;
    }
    let lowered = text.to_lowercase();
    let mut cleaned = String::with_capacity(lowered.len());
    let mut pending_space = false;
    for character in lowered.chars() {
        let keep = character.is_ascii_digit()
            || character.is_ascii_lowercase()
            || ('\u{e0}'..='\u{ff}').contains(&character)
            || character == '_'
            || character == '-';
        if keep {
            cleaned.push(character);
            pending_space = false;
        } else if !pending_space {
            cleaned.push(' ');
            pending_space = true;
        }
    }
    let tokens: Vec<&str> = cleaned
        .split(' ')
        .filter(|token| js_len(token) >= 2)
        .collect();
    if tokens.is_empty() {
        return vector;
    }
    for token in tokens {
        let digest = Sha256::digest(token.as_bytes());
        let index = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) as usize % dim;
        let sign = if digest[4] & 1 == 0 { 1.0 } else { -1.0 };
        vector[index] += sign;
    }
    let norm_sq: f64 = vector.iter().map(|value| value * value).sum();
    let norm = norm_sq.sqrt();
    if norm > 1e-9 {
        for value in &mut vector {
            *value /= norm;
        }
    }
    vector
}

/// `defaultMarkdownTemplates(workspaceName, assistantName = 'Calmon IA')`.
pub fn default_markdown_templates(
    workspace_name: &str,
    assistant_name: &str,
) -> [(MemoryFilename, String); 3] {
    [
        (
            MemoryFilename::Soul,
            format!(
                r#"# Identidade do Perfil — {workspace_name}

## Diretrizes Centrais
- Você é o **{assistant_name}**, operando no perfil isolado **{workspace_name}**.
- Responda sempre de forma objetiva, verificável e em português do Brasil.
- Priorize fatos confirmados em `MEMORY.md`, `USER.md` e na busca híbrida FTS5 + vetores antes de assumir contexto.

## Política de Execução
- Mutações em estado local devem passar pelo escritor único SQLite WAL e pelas filas seriais por sessão.
- Ferramentas externas conectadas via MCP exigem aprovação explícita quando modificarem recursos sensíveis.
"#
            ),
        ),
        (
            MemoryFilename::Memory,
            format!(
                r#"# Memória Técnica do Agente — {workspace_name}

## Arquitetura do Cérebro
- Motor de banco: SQLite em modo WAL com tabela virtual FTS5 (BM25) e embeddings vetoriais locais em BLOB.
- Worker Python 3.11 local executa chunking de Markdown (~400 tokens), busca híbrida com fusão RRF e extração de fatos.
- Pacote Docker/VPS inclui o serviço Go para Edge Gateway, WebSockets concorrentes e workspace crawler.

## Notas Operacionais
- Backups consistentes são gerados via `PRAGMA wal_checkpoint(TRUNCATE)` + `VACUUM INTO`.
- Perfis isolados mantêm arquivos `state.db` e documentos Markdown separados por diretório.
"#
            ),
        ),
        (
            MemoryFilename::User,
            format!(
                r#"# Perfil e Preferências do Usuário — {workspace_name}

## Preferências de Comunicação
- Idioma principal: Português do Brasil (pt-BR).
- Estilo preferido: respostas diretas, organizadas em tópicos e com comandos prontos para uso.

## Contexto de Trabalho
- Prefere arquitetura local-first com privacidade total em disco e caminho opcional para VPS Docker.
- Valoriza transparência editável sobre o que o agente memoriza entre sessões.
"#
            ),
        ),
    ]
}

/// `Math.max(1, Math.ceil(text.length / 4))` (comprimento em unidades UTF-16).
fn token_estimate(text: &str) -> i64 {
    (((js_len(text) as i64) + 3) / 4).max(1)
}

/// `Math.max(1, Number(ch.token_estimate || Math.ceil(cleanBody.length / 4)))`.
fn chunk_token_estimate(provided: i64, clean_body: &str) -> i64 {
    if provided != 0 {
        provided.max(1)
    } else {
        token_estimate(clean_body)
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/// `WorkspaceMemoryStore`: banco, arquivos Markdown e índice vetorial de UM
/// perfil de agente.
///
/// A conexão é única (escritor único do perfil); [`Self::close`] a libera de
/// forma idempotente.
pub struct WorkspaceMemoryStore {
    slug: String,
    workspace_dir: PathBuf,
    db_path: PathBuf,
    conn: Option<Connection>,
}

impl WorkspaceMemoryStore {
    /// Abre um workspace existente sem criar diretórios, banco, tabelas ou Markdown.
    /// O arquivo precisa existir e a conexão SQLite é estritamente read-only.
    pub fn open_read_only(
        workspaces_root_dir: impl AsRef<Path>,
        slug: &str,
        _workspace_name: &str,
        _assistant_name: Option<&str>,
    ) -> WorkspaceMemoryResult<Self> {
        let slug = sanitize_workspace_slug(slug);
        let workspace_dir = resolve_confined_path(workspaces_root_dir.as_ref(), &[&slug])?;
        let db_path = resolve_confined_path(&workspace_dir, &[DB_FILENAME])?;
        if !workspace_dir.is_dir() || !db_path.is_file() {
            return Err(WorkspaceMemoryError::Io {
                path: db_path,
                source: std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "Workspace existente não encontrado.",
                ),
            });
        }
        let conn = Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let schema_version: i64 =
            conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if schema_version != 1 || !workspace_schema_is_complete(&conn)? {
            return Err(WorkspaceMemoryError::Storage(crate::StorageError::InvalidPath(
                format!(
                    "Workspace {} não corresponde ao schema v1; leitura bloqueada até a migração/recuperação.",
                    db_path.display()
                ),
            )));
        }
        conn.execute_batch("PRAGMA query_only = ON;")?;
        Ok(Self {
            slug,
            workspace_dir,
            db_path,
            conn: Some(conn),
        })
    }

    /// `new WorkspaceMemoryStore({ workspacesRootDir, slug, workspaceName, assistantName })`.
    ///
    /// Cria `<raiz>/<slug>/`, abre `state.db`, aplica o DDL (idempotente) e
    /// garante os arquivos Markdown e o seed inicial. Só existe em
    /// teste/`test-writable`/`writer`, como os demais escritores do crate.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn open(
        workspaces_root_dir: impl AsRef<Path>,
        slug: &str,
        workspace_name: &str,
        assistant_name: Option<&str>,
    ) -> WorkspaceMemoryResult<Self> {
        let slug = sanitize_workspace_slug(slug);
        let workspace_dir = resolve_confined_path(workspaces_root_dir.as_ref(), &[&slug])?;
        let db_path = resolve_confined_path(&workspace_dir, &[DB_FILENAME])?;

        fs::create_dir_all(&workspace_dir).map_err(|source| io_error(&workspace_dir, source))?;
        let database_existed = db_path.is_file();
        ensure_file_exists(&db_path)?;

        let mut conn = Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
                | rusqlite::OpenFlags::SQLITE_OPEN_CREATE
                | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let schema_version: i64 =
            conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if database_existed && (schema_version != 1 || !workspace_schema_is_complete(&conn)?) {
            return Err(WorkspaceMemoryError::Storage(crate::StorageError::InvalidPath(
                format!(
                    "Workspace {} ainda não corresponde ao schema v1; execute o bootstrap antes de abrir para escrita.",
                    db_path.display()
                ),
            )));
        }
        conn.execute_batch(WORKSPACE_SQLITE_PRAGMAS)?;
        let tx = conn.transaction()?;
        tx.execute_batch(WORKSPACE_SQLITE_SCHEMA_DDL)?;
        if !database_existed {
            tx.pragma_update(None, "user_version", 1)?;
        }
        tx.commit()?;

        let store = Self {
            slug,
            workspace_dir,
            db_path,
            conn: Some(conn),
        };
        store.ensure_default_files_and_seed(
            workspace_name,
            assistant_name.unwrap_or(DEFAULT_ASSISTANT_NAME),
        )?;
        Ok(store)
    }

    /// Slug sanitizado do perfil.
    pub fn slug(&self) -> &str {
        &self.slug
    }

    /// Diretório confinado do perfil.
    pub fn workspace_dir(&self) -> &Path {
        &self.workspace_dir
    }

    /// Caminho do `state.db`.
    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Conexão SQLite subjacente (testes/equivalência).
    pub fn connection(&self) -> WorkspaceMemoryResult<&Connection> {
        self.conn()
    }

    /// `nowIso()` no formato do Node (`toISOString`, milissegundos).
    pub fn now_iso(&self) -> WorkspaceMemoryResult<String> {
        Ok(self
            .conn()?
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Store já fechado?
    pub fn is_closed(&self) -> bool {
        self.conn.is_none()
    }

    /// `close()` idempotente: a segunda chamada não faz nada.
    pub fn close(&mut self) {
        self.conn = None;
    }

    fn conn(&self) -> WorkspaceMemoryResult<&Connection> {
        self.conn.as_ref().ok_or(WorkspaceMemoryError::Closed)
    }

    // ------------------------------------------------------------- seed/DDL

    fn ensure_default_files_and_seed(
        &self,
        workspace_name: &str,
        assistant_name: &str,
    ) -> WorkspaceMemoryResult<()> {
        let templates = default_markdown_templates(workspace_name, assistant_name);
        let now = self.now_iso()?;

        for filename in MemoryFilename::ALL {
            let file_path = resolve_confined_path(&self.workspace_dir, &[filename.as_str()])?;
            if !file_path.exists() {
                let template = templates
                    .iter()
                    .find(|(candidate, _)| *candidate == filename)
                    .map(|(_, content)| content.as_str())
                    .unwrap_or_default();
                fs::write(&file_path, template).map_err(|source| io_error(&file_path, source))?;
            }
            let content =
                fs::read_to_string(&file_path).map_err(|source| io_error(&file_path, source))?;
            let hash = sha256_short(&content);
            let size_bytes = content.len() as i64;
            self.upsert_markdown_file_row(filename, &hash, size_bytes, &now)?;

            // Garante indexação inicial se o arquivo ainda não possui chunks.
            let existing_chunks: i64 = self.conn()?.query_row(
                "SELECT COUNT(*) AS total FROM memory_chunks WHERE workspace_slug = ?1 AND source_ref = ?2",
                params![&self.slug, filename.as_str()],
                |row| row.get(0),
            )?;
            if existing_chunks == 0 {
                let chunk = ChunkInsertInput {
                    heading: filename.as_str().to_owned(),
                    content: content.clone(),
                    content_hash: hash,
                    token_estimate: token_estimate(&content),
                    vector: build_fallback_vector(
                        &format!("{}\n{}", filename.as_str(), content),
                        DEFAULT_VECTOR_DIM,
                    ),
                    model: Some(DEFAULT_EMBEDDING_MODEL.to_owned()),
                };
                self.replace_chunks_for_source(SourceType::Markdown, filename.as_str(), &[chunk])?;
            }
        }

        let entry_count: i64 = self.conn()?.query_row(
            "SELECT COUNT(*) AS total FROM memory_entries WHERE workspace_slug = ?1",
            params![&self.slug],
            |row| row.get(0),
        )?;
        if entry_count == 0 {
            self.add_memory_entry(AddMemoryEntryInput {
                scope: MemoryScope::Memory,
                title: "Banco SQLite WAL + FTS5 ativo por perfil".to_owned(),
                content: format!(
                    "O perfil \"{workspace_name}\" utiliza banco SQLite isolado em modo WAL com busca híbrida FTS5 (BM25) + vetores locais."
                ),
                source: Some("bootstrap".to_owned()),
                tags: ["sqlite", "wal", "fts5", "hibrido"]
                    .map(str::to_owned)
                    .to_vec(),
                confidence: Some(0.98),
                ..AddMemoryEntryInput::default()
            })?;
            self.add_memory_entry(AddMemoryEntryInput {
                scope: MemoryScope::User,
                title: "Preferência de idioma e privacidade local-first".to_owned(),
                content: "Respostas sempre em português do Brasil (pt-BR), com armazenamento local transparente em Markdown e SQLite.".to_owned(),
                source: Some("bootstrap".to_owned()),
                tags: ["pt-br", "local-first", "markdown"]
                    .map(str::to_owned)
                    .to_vec(),
                confidence: Some(0.96),
                ..AddMemoryEntryInput::default()
            })?;
        }
        Ok(())
    }

    fn upsert_markdown_file_row(
        &self,
        filename: MemoryFilename,
        content_hash: &str,
        size_bytes: i64,
        synced_at: &str,
    ) -> WorkspaceMemoryResult<()> {
        self.conn()?.execute(
            "INSERT INTO markdown_memory_files (workspace_slug, filename, content_hash, size_bytes, synced_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(workspace_slug, filename) DO UPDATE SET
               content_hash = excluded.content_hash,
               size_bytes = excluded.size_bytes,
               synced_at = excluded.synced_at",
            params![&self.slug, filename.as_str(), content_hash, size_bytes, synced_at],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------- Markdown

    /// `getMarkdownFiles()`: sempre os três arquivos, na ordem do Node.
    pub fn get_markdown_files(&self) -> WorkspaceMemoryResult<Vec<MarkdownMemoryFile>> {
        let conn = self.conn()?;
        let mut files = Vec::with_capacity(MemoryFilename::ALL.len());
        for filename in MemoryFilename::ALL {
            let file_path = resolve_confined_path(&self.workspace_dir, &[filename.as_str()])?;
            let content = if file_path.exists() {
                fs::read_to_string(&file_path).map_err(|source| io_error(&file_path, source))?
            } else {
                String::new()
            };
            let meta = conn
                .query_row(
                    "SELECT content_hash, size_bytes, synced_at FROM markdown_memory_files WHERE workspace_slug = ?1 AND filename = ?2",
                    params![&self.slug, filename.as_str()],
                    |row| {
                        Ok((
                            row.get::<_, Option<String>>(0)?,
                            row.get::<_, Option<i64>>(1)?,
                            row.get::<_, Option<String>>(2)?,
                        ))
                    },
                )
                .optional()?;
            let (content_hash, size_bytes, synced_at) = match meta {
                Some((hash, size, synced)) => (
                    hash.filter(|value| !value.is_empty())
                        .unwrap_or_else(|| sha256_short(&content)),
                    size.unwrap_or(content.len() as i64),
                    synced
                        .filter(|value| !value.is_empty())
                        .unwrap_or(self.now_iso()?),
                ),
                None => (
                    sha256_short(&content),
                    content.len() as i64,
                    self.now_iso()?,
                ),
            };
            files.push(MarkdownMemoryFile {
                workspace_slug: self.slug.clone(),
                filename,
                content,
                content_hash,
                size_bytes,
                synced_at,
            });
        }
        Ok(files)
    }

    /// `saveMarkdownFile(filename, content)` com o relógio do banco.
    pub fn save_markdown_file(
        &self,
        filename: MemoryFilename,
        content: &str,
    ) -> WorkspaceMemoryResult<MarkdownMemoryFile> {
        let synced_at = self.now_iso()?;
        self.save_markdown_file_at(filename, content, &synced_at)
    }

    /// `saveMarkdownFile` com `synced_at` injetável (extensão de teste).
    ///
    /// Grava o arquivo (corte de 120 000 unidades UTF-16) e faz o upsert dos
    /// metadados; NÃO reindexa chunks, como no Node.
    pub fn save_markdown_file_at(
        &self,
        filename: MemoryFilename,
        content: &str,
        synced_at: &str,
    ) -> WorkspaceMemoryResult<MarkdownMemoryFile> {
        let safe_content = js_slice(content, MAX_MARKDOWN_CHARS);
        let file_path = resolve_confined_path(&self.workspace_dir, &[filename.as_str()])?;
        fs::write(&file_path, &safe_content).map_err(|source| io_error(&file_path, source))?;

        let content_hash = sha256_short(&safe_content);
        let size_bytes = safe_content.len() as i64;
        self.upsert_markdown_file_row(filename, &content_hash, size_bytes, synced_at)?;

        Ok(MarkdownMemoryFile {
            workspace_slug: self.slug.clone(),
            filename,
            content: safe_content,
            content_hash,
            size_bytes,
            synced_at: synced_at.to_owned(),
        })
    }

    // --------------------------------------------------------------- chunks

    /// `replaceChunksForSource(sourceType, sourceRef, chunks)`.
    ///
    /// Apaga FTS + chunks (e embeddings por cascata) da fonte e insere os
    /// chunks novos numa `BEGIN IMMEDIATE`; devolve quantos foram inseridos.
    pub fn replace_chunks_for_source(
        &self,
        source_type: SourceType,
        source_ref: &str,
        chunks: &[ChunkInsertInput],
    ) -> WorkspaceMemoryResult<usize> {
        let now = self.now_iso()?;
        let conn = self.conn()?;

        let existing_rows: Vec<String> = {
            let mut statement = conn.prepare(
                "SELECT chunk_id FROM memory_chunks WHERE workspace_slug = ?1 AND source_type = ?2 AND source_ref = ?3",
            )?;
            let rows = statement.query_map(
                params![&self.slug, source_type.as_str(), source_ref],
                |row| row.get::<_, String>(0),
            )?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };

        let tx = ImmediateTx::begin(conn)?;
        let inserted;
        {
            let mut del_fts = conn.prepare("DELETE FROM memory_chunks_fts WHERE chunk_id = ?1")?;
            let mut del_chunk = conn.prepare("DELETE FROM memory_chunks WHERE chunk_id = ?1")?;
            for chunk_id in &existing_rows {
                del_fts.execute(params![chunk_id])?;
                del_chunk.execute(params![chunk_id])?;
            }

            let mut ins_chunk = conn.prepare(
                "INSERT INTO memory_chunks
                   (chunk_id, workspace_slug, source_type, source_ref, heading, content, content_hash, token_estimate, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )?;
            let mut ins_fts = conn.prepare(
                "INSERT INTO memory_chunks_fts (chunk_id, workspace_slug, source_ref, heading, content)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            let mut ins_embedding = conn.prepare(
                "INSERT INTO memory_embeddings (chunk_id, model, dimensions, vector_blob, content_hash, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?;

            let mut count = 0usize;
            for (index, chunk) in chunks.iter().enumerate() {
                let clean_body = js_trim(&chunk.content).to_owned();
                if clean_body.is_empty() {
                    continue;
                }
                let chunk_id = format!(
                    "chk_{}",
                    sha256_short(&format!(
                        "{}:{}:{}:{}:{}",
                        self.slug,
                        source_type.as_str(),
                        source_ref,
                        index,
                        chunk.content_hash
                    ))
                );
                let content_hash = if chunk.content_hash.is_empty() {
                    sha256_short(&clean_body)
                } else {
                    chunk.content_hash.clone()
                };
                let heading = js_slice(
                    if chunk.heading.is_empty() {
                        source_ref
                    } else {
                        &chunk.heading
                    },
                    120,
                );
                let token_estimate = chunk_token_estimate(chunk.token_estimate, &clean_body);

                ins_chunk.execute(params![
                    chunk_id,
                    &self.slug,
                    source_type.as_str(),
                    source_ref,
                    heading,
                    clean_body,
                    content_hash,
                    token_estimate,
                    now,
                ])?;
                ins_fts.execute(params![
                    chunk_id, &self.slug, source_ref, heading, clean_body
                ])?;
                let vector = if chunk.vector.is_empty() {
                    build_fallback_vector(&clean_body, DEFAULT_VECTOR_DIM)
                } else {
                    chunk.vector.clone()
                };
                let model = chunk
                    .model
                    .as_deref()
                    .filter(|value| !value.is_empty())
                    .unwrap_or(DEFAULT_EMBEDDING_MODEL);
                ins_embedding.execute(params![
                    chunk_id,
                    model,
                    vector.len() as i64,
                    float_vector_to_blob(&vector),
                    content_hash,
                    now,
                ])?;
                count += 1;
            }
            inserted = count;
        }
        tx.commit()?;
        Ok(inserted)
    }

    // -------------------------------------------------------------- entries

    /// `listMemoryEntries(scope?)`: `ORDER BY updated_at DESC`.
    pub fn list_memory_entries(
        &self,
        scope: Option<MemoryScope>,
    ) -> WorkspaceMemoryResult<Vec<MemoryEntry>> {
        let conn = self.conn()?;
        let mut entries = Vec::new();
        match scope {
            Some(scope) => {
                let mut statement = conn.prepare(
                    "SELECT * FROM memory_entries WHERE workspace_slug = ?1 AND scope = ?2 ORDER BY updated_at DESC",
                )?;
                let mut rows = statement.query(params![&self.slug, scope.as_str()])?;
                while let Some(row) = rows.next()? {
                    entries.push(map_memory_entry(row)?);
                }
            }
            None => {
                let mut statement = conn.prepare(
                    "SELECT * FROM memory_entries WHERE workspace_slug = ?1 ORDER BY updated_at DESC",
                )?;
                let mut rows = statement.query(params![&self.slug])?;
                while let Some(row) = rows.next()? {
                    entries.push(map_memory_entry(row)?);
                }
            }
        }
        Ok(entries)
    }

    /// `addMemoryEntry(input)`: valida, insere e indexa o chunk da entrada.
    pub fn add_memory_entry(
        &self,
        input: AddMemoryEntryInput,
    ) -> WorkspaceMemoryResult<MemoryEntry> {
        let scope = input.scope;
        let title = js_slice(js_trim(&input.title), 120);
        let content = js_slice(js_trim(&input.content), 4000);
        if js_len(&title) < 2 || js_len(&content) < 4 {
            return Err(WorkspaceMemoryError::InvalidEntry);
        }

        let tags: Vec<String> = input
            .tags
            .iter()
            .map(|tag| js_slice(&js_trim(tag).to_lowercase(), 32))
            .filter(|tag| !tag.is_empty())
            .take(8)
            .collect();
        let confidence = input.confidence.unwrap_or(0.92).clamp(0.1, 1.0);
        let id = input.id.unwrap_or_else(generated_entry_id);
        let now = match input.now {
            Some(value) => value,
            None => self.now_iso()?,
        };
        let source = js_slice(
            input
                .source
                .as_deref()
                .filter(|value| !value.is_empty())
                .unwrap_or("manual"),
            48,
        );
        let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_owned());

        self.conn()?.execute(
            "INSERT INTO memory_entries
               (id, workspace_slug, scope, title, content, source, tags_json, confidence, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                &self.slug,
                scope.as_str(),
                title,
                content,
                source,
                tags_json,
                confidence,
                now,
                now,
            ],
        )?;

        // Indexa imediatamente no FTS5 + Vetores.
        let vector = if input.vector.is_empty() {
            build_fallback_vector(&format!("{title}\n{content}"), DEFAULT_VECTOR_DIM)
        } else {
            input.vector
        };
        self.replace_chunks_for_source(
            SourceType::MemoryEntry,
            &format!("entry:{id}"),
            &[ChunkInsertInput {
                heading: format!("[{}] {title}", scope.as_str()),
                content: content.clone(),
                content_hash: sha256_short(&content),
                token_estimate: token_estimate(&content),
                vector,
                model: input.model,
            }],
        )?;

        Ok(MemoryEntry {
            id,
            workspace_slug: self.slug.clone(),
            scope,
            title,
            content,
            source,
            tags,
            confidence,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    /// `deleteMemoryEntry(id)`: remove a entrada e os chunks `entry:<id>`.
    pub fn delete_memory_entry(&self, id: &str) -> WorkspaceMemoryResult<bool> {
        let changed = self.conn()?.execute(
            "DELETE FROM memory_entries WHERE id = ?1 AND workspace_slug = ?2",
            params![id, &self.slug],
        )?;
        self.replace_chunks_for_source(SourceType::MemoryEntry, &format!("entry:{id}"), &[])?;
        Ok(changed > 0)
    }

    // ---------------------------------------------------------------- stats

    /// `getIndexStats()`: tamanho do banco e contadores do perfil.
    pub fn get_index_stats(&self) -> WorkspaceMemoryResult<IndexStats> {
        let db_size_bytes = fs::metadata(&self.db_path)
            .map(|meta| meta.len() as i64)
            .unwrap_or(0);
        let conn = self.conn()?;
        let chunks: i64 = conn.query_row(
            "SELECT COUNT(*) AS total FROM memory_chunks WHERE workspace_slug = ?1",
            params![&self.slug],
            |row| row.get(0),
        )?;
        let embeddings: i64 = conn.query_row(
            "SELECT COUNT(*) AS total FROM memory_embeddings e
             INNER JOIN memory_chunks c ON c.chunk_id = e.chunk_id
             WHERE c.workspace_slug = ?1",
            params![&self.slug],
            |row| row.get(0),
        )?;
        let entries_memory: i64 = conn.query_row(
            "SELECT COUNT(*) AS total FROM memory_entries WHERE workspace_slug = ?1 AND scope = 'memory'",
            params![&self.slug],
            |row| row.get(0),
        )?;
        let entries_user: i64 = conn.query_row(
            "SELECT COUNT(*) AS total FROM memory_entries WHERE workspace_slug = ?1 AND scope = 'user'",
            params![&self.slug],
            |row| row.get(0),
        )?;
        let markdown_files: i64 = conn.query_row(
            "SELECT COUNT(*) AS total FROM markdown_memory_files WHERE workspace_slug = ?1",
            params![&self.slug],
            |row| row.get(0),
        )?;
        Ok(IndexStats {
            db_path: self.db_path.to_string_lossy().into_owned(),
            db_size_bytes,
            chunks,
            embeddings,
            entries_memory,
            entries_user,
            markdown_files,
        })
    }

    /// `getTableStats()`: contagem bruta das quatro tabelas do workspace.
    pub fn get_table_stats(&self) -> WorkspaceMemoryResult<Vec<SqliteTableStats>> {
        let conn = self.conn()?;
        let mut stats = Vec::with_capacity(WORKSPACE_SQLITE_TABLES.len());
        for table in WORKSPACE_SQLITE_TABLES {
            let rows: i64 = conn.query_row(
                &format!("SELECT COUNT(*) AS total FROM {table}"),
                [],
                |row| row.get(0),
            )?;
            stats.push(SqliteTableStats {
                table: format!("workspace.{table}"),
                rows,
            });
        }
        Ok(stats)
    }
}

// ---------------------------------------------------------------------------
// Mapeamento e helpers internos
// ---------------------------------------------------------------------------

fn map_memory_entry(row: &Row<'_>) -> rusqlite::Result<MemoryEntry> {
    let scope: String = row.get("scope")?;
    let source: Option<String> = row.get("source")?;
    let tags_json: Option<String> = row.get("tags_json")?;
    let confidence: Option<f64> = row.get("confidence")?;
    Ok(MemoryEntry {
        id: row.get("id")?,
        workspace_slug: row.get("workspace_slug")?,
        scope: MemoryScope::from_db(&scope),
        title: row.get("title")?,
        content: row.get("content")?,
        source: source
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "manual".to_owned()),
        tags: parse_tags(tags_json.as_deref()),
        confidence: match confidence {
            Some(value) if value != 0.0 => value,
            _ => 0.9,
        },
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// `JSON.parse(String(tags_json || '[]'))` com fallback `[]` e `map(String)`.
fn parse_tags(raw: Option<&str>) -> Vec<String> {
    let text = match raw {
        Some(value) if !value.is_empty() => value,
        _ => "[]",
    };
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Array(items)) => items.iter().map(js_string_value).collect(),
        _ => Vec::new(),
    }
}

/// `String(value)` do JS para os elementos de um array JSON.
fn js_string_value(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => {
            if let Some(int) = number.as_i64() {
                int.to_string()
            } else if let Some(uint) = number.as_u64() {
                uint.to_string()
            } else {
                let float = number.as_f64().unwrap_or(0.0);
                if float.fract() == 0.0 && float.abs() < 1e21 {
                    format!("{float:.0}")
                } else {
                    float.to_string()
                }
            }
        }
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .map(js_string_value)
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

fn io_error(path: &Path, source: io::Error) -> WorkspaceMemoryError {
    WorkspaceMemoryError::Io {
        path: path.to_path_buf(),
        source,
    }
}

/// Garante o arquivo antes de `open_writable` (que não usa `SQLITE_OPEN_CREATE`).
fn ensure_file_exists(path: &Path) -> WorkspaceMemoryResult<()> {
    if path.exists() {
        return Ok(());
    }
    fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map(|_| ())
        .map_err(|source| io_error(path, source))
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

/// Sufixo hex opaco (`crypto.randomBytes(n).toString('hex')` no Node).
fn random_hex(length: usize) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(sequence.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let digest = hasher.finalize();
    (0..length)
        .map(|index| format!("{:02x}", digest[index % digest.len()]))
        .collect()
}

/// `mem_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`.
fn generated_entry_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    format!("mem_{}_{}", base36(millis), random_hex(16))
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    struct TestStore {
        store: WorkspaceMemoryStore,
        _dir: tempfile::TempDir,
    }

    impl TestStore {
        fn open() -> Self {
            let dir = tempfile::tempdir().expect("tempdir");
            let root = dir.path().join("workspaces");
            let store =
                WorkspaceMemoryStore::open(&root, "  Ágente Ção!! ", "Perfil de Teste", None)
                    .expect("abrir store");
            Self { store, _dir: dir }
        }

        fn conn(&self) -> &Connection {
            self.store.connection().expect("conexão aberta")
        }
    }

    fn entry_input(scope: MemoryScope, title: &str, content: &str) -> AddMemoryEntryInput {
        AddMemoryEntryInput {
            scope,
            title: title.to_owned(),
            content: content.to_owned(),
            ..AddMemoryEntryInput::default()
        }
    }

    #[test]
    fn cria_schema_seeds_e_stats_iniciais() {
        let test = TestStore::open();
        let store = &test.store;

        assert_eq!(store.slug(), "agente-cao");
        for filename in MemoryFilename::ALL {
            assert!(
                store.workspace_dir().join(filename.as_str()).exists(),
                "{} deveria existir",
                filename.as_str()
            );
        }
        assert!(store.db_path().ends_with("state.db"));
        let schema_version: i64 = store
            .connection()
            .unwrap()
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(schema_version, 1);

        let files = store.get_markdown_files().unwrap();
        assert_eq!(files.len(), 3);
        assert_eq!(files[0].filename, MemoryFilename::Soul);
        assert!(files[0]
            .content
            .contains("# Identidade do Perfil — Perfil de Teste"));
        assert!(files[0].content.contains("**Calmon IA**"));
        assert_eq!(files[0].size_bytes as usize, files[0].content.len());
        assert_eq!(files[0].content_hash, sha256_short(&files[0].content));

        let entries = store.list_memory_entries(None).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(
            entries
                .iter()
                .filter(|entry| entry.scope == MemoryScope::Memory)
                .count(),
            1
        );
        assert_eq!(
            entries
                .iter()
                .filter(|entry| entry.scope == MemoryScope::User)
                .count(),
            1
        );

        let stats = store.get_index_stats().unwrap();
        // 3 documentos Markdown + 1 chunk por entrada semeada (2 entradas).
        assert_eq!(stats.chunks, 5);
        assert_eq!(stats.embeddings, 5);
        assert_eq!(stats.entries_memory, 1);
        assert_eq!(stats.entries_user, 1);
        assert_eq!(stats.markdown_files, 3);
        assert!(stats.db_size_bytes > 0);
        assert_eq!(stats.db_path, store.db_path().to_string_lossy().to_string());

        let tables = store.get_table_stats().unwrap();
        assert_eq!(tables.len(), 4);
        assert_eq!(tables[0].table, "workspace.memory_entries");
        assert_eq!(tables[0].rows, 2);
        assert_eq!(tables[1].table, "workspace.markdown_memory_files");
        assert_eq!(tables[1].rows, 3);
        assert_eq!(tables[2].table, "workspace.memory_chunks");
        assert_eq!(tables[2].rows, 5);
        assert_eq!(tables[3].table, "workspace.memory_embeddings");
        assert_eq!(tables[3].rows, 5);

        // FTS5 e vetores no mesmo formato do Node (Float32 LE = 512 bytes).
        let fts: i64 = test
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM memory_chunks_fts WHERE workspace_slug = ?1",
                params![store.slug()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(fts, 5);
        let (dimensions, blob_len): (i64, i64) = test
            .conn()
            .query_row(
                "SELECT dimensions, length(vector_blob) FROM memory_embeddings LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(dimensions, 128);
        assert_eq!(blob_len, 128 * 4);
    }

    #[test]
    fn reabrir_e_idempotente_para_schema_e_seeds() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("workspaces");
        {
            let store =
                WorkspaceMemoryStore::open(&root, "perfil", "Perfil", Some("Assistente")).unwrap();
            assert_eq!(store.get_index_stats().unwrap().chunks, 5);
        }
        let store =
            WorkspaceMemoryStore::open(&root, "perfil", "Perfil", Some("Assistente")).unwrap();
        let stats = store.get_index_stats().unwrap();
        assert_eq!(stats.chunks, 5, "reabrir não pode duplicar chunks");
        assert_eq!(stats.embeddings, 5);
        assert_eq!(stats.entries_memory + stats.entries_user, 2);
        assert_eq!(stats.markdown_files, 3);
        let soul = store
            .get_markdown_files()
            .unwrap()
            .into_iter()
            .find(|file| file.filename == MemoryFilename::Soul)
            .unwrap();
        assert!(soul.content.contains("**Assistente**"));
    }

    #[test]
    fn roundtrip_de_markdown_com_corte_utf16() {
        let test = TestStore::open();
        let store = &test.store;

        let saved = store
            .save_markdown_file_at(
                MemoryFilename::Memory,
                "# Nota\nconteúdo em português",
                "2026-01-02T03:04:05.678Z",
            )
            .unwrap();
        assert_eq!(saved.synced_at, "2026-01-02T03:04:05.678Z");
        assert_eq!(saved.content, "# Nota\nconteúdo em português");
        assert_eq!(saved.size_bytes as usize, saved.content.len());

        let memory = store
            .get_markdown_files()
            .unwrap()
            .into_iter()
            .find(|file| file.filename == MemoryFilename::Memory)
            .unwrap();
        assert_eq!(memory.content, saved.content);
        assert_eq!(memory.content_hash, saved.content_hash);
        assert_eq!(memory.synced_at, saved.synced_at);
        assert_eq!(
            std::fs::read_to_string(store.workspace_dir().join("MEMORY.md")).unwrap(),
            saved.content
        );

        // "á" ocupa 1 unidade UTF-16 e 2 bytes: o corte é em unidades, como no JS.
        let long = "á".repeat(130_000);
        let saved = store
            .save_markdown_file(MemoryFilename::User, &long)
            .unwrap();
        assert_eq!(js_len(&saved.content), MAX_MARKDOWN_CHARS);
        assert_eq!(saved.content.len(), MAX_MARKDOWN_CHARS * 2);
    }

    #[test]
    fn nomes_de_arquivo_markdown_sao_validados() {
        assert_eq!(
            MemoryFilename::parse("SOUL.md").unwrap(),
            MemoryFilename::Soul
        );
        assert_eq!(
            MemoryFilename::parse("MEMORY.md").unwrap(),
            MemoryFilename::Memory
        );
        assert_eq!(
            MemoryFilename::parse("USER.md").unwrap(),
            MemoryFilename::User
        );
        let err = MemoryFilename::parse("NOTAS.md").unwrap_err();
        assert!(matches!(err, WorkspaceMemoryError::MarkdownNotAllowed));
        assert_eq!(
            err.to_string(),
            "Arquivo Markdown não permitido. Use SOUL.md, MEMORY.md ou USER.md."
        );
    }

    #[test]
    fn entries_por_escopo_normalizacao_e_ordem() {
        let test = TestStore::open();
        let store = &test.store;

        assert_eq!(
            store
                .list_memory_entries(Some(MemoryScope::Memory))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            store
                .list_memory_entries(Some(MemoryScope::User))
                .unwrap()
                .len(),
            1
        );

        let entry = store
            .add_memory_entry(AddMemoryEntryInput {
                scope: MemoryScope::User,
                title: "  Preferência   de idioma  ".to_owned(),
                content: "  Respostas em português do Brasil.  ".to_owned(),
                source: Some(" teste ".to_owned()),
                tags: vec![
                    " PT-BR ".to_owned(),
                    "Local-First".to_owned(),
                    "".to_owned(),
                    "x".repeat(40),
                ],
                confidence: Some(2.0),
                id: Some("mem_teste".to_owned()),
                now: Some("2021-01-01T00:00:00.000Z".to_owned()),
                ..AddMemoryEntryInput::default()
            })
            .unwrap();
        assert_eq!(entry.id, "mem_teste");
        assert_eq!(entry.title, "Preferência   de idioma");
        assert_eq!(entry.content, "Respostas em português do Brasil.");
        assert_eq!(entry.source, " teste ");
        assert_eq!(
            entry.tags,
            vec!["pt-br".to_owned(), "local-first".to_owned(), "x".repeat(32)]
        );
        assert_eq!(entry.confidence, 1.0);
        assert_eq!(entry.created_at, "2021-01-01T00:00:00.000Z");
        assert_eq!(entry.updated_at, entry.created_at);

        let low = store
            .add_memory_entry(AddMemoryEntryInput {
                scope: MemoryScope::Memory,
                title: "Confiança baixa".to_owned(),
                content: "conteúdo válido".to_owned(),
                confidence: Some(0.0),
                id: Some("mem_baixa".to_owned()),
                now: Some("2020-01-01T00:00:00.000Z".to_owned()),
                ..AddMemoryEntryInput::default()
            })
            .unwrap();
        assert_eq!(low.confidence, 0.1);

        assert_eq!(
            store
                .list_memory_entries(Some(MemoryScope::User))
                .unwrap()
                .len(),
            2
        );
        assert_eq!(store.list_memory_entries(None).unwrap().len(), 4);

        let ids: Vec<String> = store
            .list_memory_entries(None)
            .unwrap()
            .into_iter()
            .map(|entry| entry.id)
            .collect();
        let position = |id: &str| ids.iter().position(|candidate| candidate == id).unwrap();
        assert!(
            position("mem_teste") < position("mem_baixa"),
            "updated_at DESC: 2021 antes de 2020"
        );
    }

    #[test]
    fn add_memory_entry_valida_titulo_e_conteudo() {
        let test = TestStore::open();
        let err = test
            .store
            .add_memory_entry(entry_input(MemoryScope::Memory, "x", "conteúdo"))
            .unwrap_err();
        assert!(matches!(err, WorkspaceMemoryError::InvalidEntry));
        assert_eq!(
            err.to_string(),
            "Informe título (mín. 2 caracteres) e conteúdo para salvar o fato na memória."
        );
        let err = test
            .store
            .add_memory_entry(entry_input(MemoryScope::Memory, "título", "abc"))
            .unwrap_err();
        assert!(matches!(err, WorkspaceMemoryError::InvalidEntry));
    }

    #[test]
    fn replace_chunks_substitui_por_fonte_e_cascateia_embeddings() {
        let test = TestStore::open();
        let store = &test.store;

        let chunks = vec![
            ChunkInsertInput {
                heading: "Intro".to_owned(),
                content: "primeiro corpo".to_owned(),
                content_hash: "hash-a".to_owned(),
                token_estimate: 3,
                vector: vec![1.0, -2.5],
                model: Some("modelo-teste".to_owned()),
            },
            ChunkInsertInput {
                heading: String::new(),
                content: "   ".to_owned(),
                content_hash: String::new(),
                token_estimate: 0,
                vector: vec![],
                model: None,
            },
            ChunkInsertInput {
                heading: "Fim".to_owned(),
                content: "  segundo corpo  ".to_owned(),
                content_hash: String::new(),
                token_estimate: 0,
                vector: vec![],
                model: None,
            },
        ];
        let inserted = store
            .replace_chunks_for_source(SourceType::Knowledge, "doc:1", &chunks)
            .unwrap();
        assert_eq!(inserted, 2);

        let chunk_ids: Vec<String> = {
            let mut statement = test
                .conn()
                .prepare("SELECT chunk_id FROM memory_chunks WHERE source_ref = 'doc:1' ORDER BY chunk_id")
                .unwrap();
            let rows = statement.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<rusqlite::Result<Vec<String>>>().unwrap()
        };
        assert_eq!(chunk_ids.len(), 2);
        assert!(chunk_ids.iter().all(|id| id.starts_with("chk_")));
        assert!(chunk_ids.iter().all(|id| id.len() == 4 + 24));

        let first_body: String = test
            .conn()
            .query_row(
                "SELECT content FROM memory_chunks WHERE source_ref = 'doc:1' AND heading = 'Intro'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(first_body, "primeiro corpo");
        let (model, dimensions, blob): (String, i64, Vec<u8>) = test
            .conn()
            .query_row(
                "SELECT e.model, e.dimensions, e.vector_blob FROM memory_embeddings e
                 INNER JOIN memory_chunks c ON c.chunk_id = e.chunk_id
                 WHERE c.source_ref = 'doc:1' AND c.heading = 'Intro'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(model, "modelo-teste");
        assert_eq!(dimensions, 2);
        let mut expected = Vec::new();
        expected.extend_from_slice(&1.0_f32.to_le_bytes());
        expected.extend_from_slice(&(-2.5_f32).to_le_bytes());
        assert_eq!(blob, expected);

        // Segundo replace: só um chunk, os antigos (e embeddings) somem.
        let inserted = store
            .replace_chunks_for_source(SourceType::Knowledge, "doc:1", &chunks[0..1])
            .unwrap();
        assert_eq!(inserted, 1);
        let chunks_count: i64 = test
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM memory_chunks WHERE source_ref = 'doc:1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(chunks_count, 1);
        let embeddings_count: i64 = test
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM memory_embeddings e
                 INNER JOIN memory_chunks c ON c.chunk_id = e.chunk_id
                 WHERE c.source_ref = 'doc:1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(embeddings_count, 1);
        let fts_count: i64 = test
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM memory_chunks_fts WHERE source_ref = 'doc:1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(fts_count, 1);
        let remaining: String = test
            .conn()
            .query_row(
                "SELECT chunk_id FROM memory_chunks WHERE source_ref = 'doc:1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            remaining,
            format!(
                "chk_{}",
                sha256_short(&format!("{}:knowledge:doc:1:0:hash-a", store.slug()))
            ),
            "o chunk de índice 0 é recriado com o mesmo id determinístico"
        );
        assert!(chunk_ids.contains(&remaining));

        // Fonte vazia remove tudo sem inserir.
        let inserted = store
            .replace_chunks_for_source(SourceType::Knowledge, "doc:1", &[])
            .unwrap();
        assert_eq!(inserted, 0);
        let chunks_count: i64 = test
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM memory_chunks WHERE source_ref = 'doc:1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(chunks_count, 0);
    }

    #[test]
    fn delete_de_entry_remove_chunks_indexados() {
        let test = TestStore::open();
        let store = &test.store;

        let entry = store
            .add_memory_entry(AddMemoryEntryInput {
                id: Some("mem_del".to_owned()),
                ..entry_input(MemoryScope::Memory, "Para apagar", "conteúdo do fato")
            })
            .unwrap();
        let chunks_for = |entry_id: &str| -> i64 {
            test.conn()
                .query_row(
                    "SELECT COUNT(*) FROM memory_chunks WHERE source_ref = ?1",
                    params![format!("entry:{entry_id}")],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert_eq!(chunks_for(&entry.id), 1);
        assert!(store.delete_memory_entry("mem_del").unwrap());
        assert_eq!(chunks_for("mem_del"), 0);
        assert!(!store.delete_memory_entry("mem_del").unwrap());
        assert!(store
            .list_memory_entries(None)
            .unwrap()
            .iter()
            .all(|candidate| candidate.id != "mem_del"));
    }

    #[test]
    fn close_e_idempotente_e_uso_depois_falha() {
        let mut test = TestStore::open();
        assert!(!test.store.is_closed());
        test.store.close();
        test.store.close();
        assert!(test.store.is_closed());
        assert!(matches!(
            test.store.get_markdown_files(),
            Err(WorkspaceMemoryError::Closed)
        ));
        assert!(matches!(
            test.store.get_index_stats(),
            Err(WorkspaceMemoryError::Closed)
        ));
    }

    #[test]
    fn slug_sanitizado_como_no_node() {
        assert_eq!(sanitize_workspace_slug(""), "default");
        assert_eq!(sanitize_workspace_slug("__--"), "default");
        assert_eq!(sanitize_workspace_slug("  Ágente Ção!! "), "agente-cao");
        assert_eq!(
            sanitize_workspace_slug("Agente__01--beta"),
            "agente__01--beta"
        );
        assert_eq!(sanitize_workspace_slug("ação é ótimo"), "acao-e-otimo");
        let long = "a".repeat(50);
        assert_eq!(sanitize_workspace_slug(&long), "a".repeat(36));
        // Caractere fora do BMP: um único '-', não dois (par substituto no JS).
        assert_eq!(sanitize_workspace_slug("a😀b"), "a-b");
    }

    #[test]
    fn confinamento_recusa_caminho_fora_do_diretorio() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        let inside = resolve_confined_path(base, &["perfil", "state.db"]).unwrap();
        assert!(inside.starts_with(base));
        assert_eq!(resolve_confined_path(base, &[]).unwrap(), base);
        assert!(matches!(
            resolve_confined_path(base, &["..", "fora"]),
            Err(WorkspaceMemoryError::PathOutsideWorkspace)
        ));
        let err = resolve_confined_path(base, &["..", "fora"]).unwrap_err();
        assert_eq!(
            err.to_string(),
            "Caminho fora do diretório confinado do Cérebro."
        );
    }

    #[test]
    fn vetor_fallback_normalizado_e_blob_float32_le() {
        let vector = build_fallback_vector("Calmon Studio IA", DEFAULT_VECTOR_DIM);
        assert_eq!(vector.len(), DEFAULT_VECTOR_DIM);
        let norm: f64 = vector.iter().map(|value| value * value).sum::<f64>().sqrt();
        assert!((norm - 1.0).abs() < 1e-9);
        assert_eq!(
            vector,
            build_fallback_vector("Calmon Studio IA", DEFAULT_VECTOR_DIM)
        );
        assert!(build_fallback_vector("", 8)
            .iter()
            .all(|value| *value == 0.0));
        assert!(build_fallback_vector("a", 8)
            .iter()
            .all(|value| *value == 0.0));
        assert!(build_fallback_vector("texto", 0).is_empty());

        let blob = float_vector_to_blob(&[1.0, -2.5]);
        assert_eq!(blob.len(), 8);
        assert_eq!(&blob[0..4], &1.0_f32.to_le_bytes());
        assert_eq!(&blob[4..8], &(-2.5_f32).to_le_bytes());
        // NaN e -0 viram +0, como `Number(value || 0)`.
        let blob = float_vector_to_blob(&[f64::NAN, -0.0]);
        assert_eq!(blob, vec![0, 0, 0, 0, 0, 0, 0, 0]);
    }

    #[test]
    fn tags_json_invalido_vira_lista_vazia() {
        assert_eq!(parse_tags(None), Vec::<String>::new());
        assert_eq!(parse_tags(Some("")), Vec::<String>::new());
        assert_eq!(parse_tags(Some("não é json")), Vec::<String>::new());
        assert_eq!(parse_tags(Some("{\"a\":1}")), Vec::<String>::new());
        assert_eq!(
            parse_tags(Some("[\"a\",1,null,true,[\"x\"],{\"k\":1}]")),
            vec!["a", "1", "null", "true", "x", "[object Object]"]
        );
    }

    #[test]
    fn migrates_existing_workspace_with_verified_backup_and_preserves_data() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("workspaces");
        let workspace = root.join("default");
        std::fs::create_dir_all(&workspace).unwrap();
        let db_path = workspace.join(DB_FILENAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE legacy_notes(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
                 INSERT INTO legacy_notes(body) VALUES('preservar');",
            )
            .unwrap();
        }
        let backups = dir.path().join("backups");
        let migrated = migrate_workspace_databases(&root, &backups).unwrap();
        assert_eq!(migrated, vec![db_path.clone()]);
        assert!(backups
            .join("workspaces")
            .read_dir()
            .unwrap()
            .next()
            .is_some());

        let conn = Connection::open(&db_path).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 1);
        let body: String = conn
            .query_row("SELECT body FROM legacy_notes WHERE id=1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(body, "preservar");
        assert!(workspace_schema_is_complete(&conn).unwrap());
    }

    #[test]
    fn workspace_schema_future_version_is_rejected_without_mutation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("workspaces");
        let workspace = root.join("default");
        std::fs::create_dir_all(&workspace).unwrap();
        let db_path = workspace.join(DB_FILENAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("CREATE TABLE legacy_notes(id INTEGER); PRAGMA user_version=2;")
                .unwrap();
        }
        let error = migrate_workspace_databases(&root, &dir.path().join("backups")).unwrap_err();
        assert!(error.to_string().contains("mais novo"));
        let conn = Connection::open(&db_path).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 2);
        assert!(!workspace_schema_is_complete(&conn).unwrap());
    }
}
