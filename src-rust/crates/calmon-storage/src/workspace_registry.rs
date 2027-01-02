//! Registro de perfis de workspace isolado
//! (`server/brain/repos/workspaceMcpRepo.ts`, classe `WorkspaceMcpRepository`).
//!
//! ## Origem Node
//!
//! - `server/brain/repos/workspaceMcpRepo.ts`: perfis isolados
//!   (`agent_workspaces`) e abertura do `WorkspaceMemoryStore`.
//! - `server/brain/sqliteBrainStore.ts`: `workspacesDir =
//!   path.join(dataDir, 'workspaces')` e injeção da identidade
//!   (`getIdentity().assistant_name`).
//! - `server/brain/models.ts` (`agent_workspaces`) e migrações 011/012 de
//!   `server/brain/migrations/registry.ts` (`owner_user_id` e o índice
//!   `idx_agent_workspaces_owner_active`).
//! - `server/brain/workspaceMemoryStore.ts`: `sanitizeWorkspaceSlug`,
//!   `resolveConfinedPath` e `WorkspaceMemoryStore`, já portados em
//!   [`crate::workspace_memory`].
//!
//! O diretório de cada perfil é `<raiz de workspaces>/<slug>/`, com a raiz
//! injetada pelo chamador (no Node ela vem de `<dataDir>/workspaces`). O layout
//! por dono de `server/brain/agentWorkspacePaths.ts`
//! (`workspaces/u_<ownerKey>/agent_<slug>/`) pertence aos pacotes de agente
//! (`agent_cores`/referências) e NÃO é usado pelo `WorkspaceMemoryStore`.
//!
//! ## Cadeia portada
//!
//! | Operação Rust | Método Node |
//! |---|---|
//! | [`WorkspaceRegistry::list_workspaces`] | `listWorkspaces` |
//! | [`WorkspaceRegistry::get_active_workspace`] | `getActiveWorkspace` |
//! | [`WorkspaceRegistry::get_workspace_store`] | `getWorkspaceStore` |
//! | [`WorkspaceRegistry::get_active_workspace_store`] | `getActiveWorkspaceStore` |
//! | [`WorkspaceRegistry::create_workspace`] | `createWorkspace` |
//! | [`WorkspaceRegistry::activate_workspace`] | `activateWorkspace` |
//! | [`WorkspaceRegistry::ensure_default_workspace`] | `ensureDefaultWorkspaceAndMcp` (só a parte de perfis) |
//!
//! ## Fora do escopo
//!
//! O seeding dos servidores MCP embutidos (`mcp_servers`), as filas seriais
//! por sessão (`session_lane_jobs`) e o gateway MCP nativo ficam para as
//! fatias de MCP/filas; `ensureDefaultWorkspaceAndMcp` foi portado apenas como
//! [`WorkspaceRegistry::ensure_default_workspace`]. A migração de diretórios
//! legados de `agentWorkspacePaths.ts` também não faz parte deste fluxo.
//!
//! ## Diferenças declaradas
//!
//! - Sem o cache LRU de `WorkspaceMemoryStore` (`MAX_OPEN_WORKSPACE_STORES =
//!   8`): cada abertura devolve um store novo, com a posse para o chamador
//!   controlar o ciclo de vida.
//! - `assistant_name` é injetado no construtor em vez de lido de
//!   `getIdentity()`; o default é `Calmon IA`.
//! - A auditoria (`audit_logs`) é gravada diretamente na conexão injetada, com
//!   o mesmo formato de id (`aud_<ms base36>_<hex>`) e os mesmos `action`,
//!   `actor`, `resource` e `detail` do Node, em vez de um callback
//!   `AuditLogAppender`.
//! - `owner_user_id` é `Option<&str>` em [`WorkspaceRegistry::get_workspace_store`]:
//!   `None` reproduz `ownerUserId === undefined` (sem checagem de dono); uma
//!   string vazia normaliza para o admin local, como no Node.
//! - A abertura do store (e as mutações que inicializam o diretório em disco)
//!   só existe em `cfg(test)`, na feature `test-writable` ou na feature
//!   `writer`, como o restante do crate; a leitura de metadados fica sempre
//!   disponível.
//! - Erros são tipados em [`WorkspaceRegistryError`]; as mensagens visíveis
//!   são idênticas às lançadas pelo Node.
//! - `nowIso()` vem do relógio do SQLite (`strftime('%Y-%m-%dT%H:%M:%fZ',
//!   'now')`), no mesmo formato de milissegundos do `toISOString` do JS.

// O módulo ainda não é re-exportado por `lib.rs` (fora do escopo desta
// fatia); sem isso, toda a API geraria `dead_code` no build padrão.
#![allow(dead_code)]

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use crate::agents::normalize_owner_user_id;
use crate::workspace_memory::{WorkspaceMemoryError, DEFAULT_ASSISTANT_NAME};
use crate::StorageError;

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use crate::agents::LEGACY_OWNER_USER_ID;

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use sha2::{Digest, Sha256};

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use crate::chat::js_trim;
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use crate::workflows::{js_len, js_slice};
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use crate::workspace_memory::{
    resolve_confined_path, sanitize_workspace_slug, WorkspaceMemoryStore,
};
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use crate::write_support::ImmediateTx;

/// Nome do banco SQLite de cada perfil (`agent_workspaces.db_filename`).
pub const DB_FILENAME: &str = "state.db";

/// Slug do perfil semeado quando não há nenhum (`ensureDefaultWorkspaceAndMcp`).
pub const DEFAULT_WORKSPACE_SLUG: &str = "default";

/// Nome do perfil default (`ensureDefaultWorkspaceAndMcp`).
pub const DEFAULT_WORKSPACE_NAME: &str = "Perfil Principal";

/// Descrição do perfil default (`ensureDefaultWorkspaceAndMcp`).
pub const DEFAULT_WORKSPACE_DESCRIPTION: &str = "Workspace local-first padrão com memória Markdown (SOUL/MEMORY/USER.md) e índice híbrido SQLite FTS5 + vetores.";

/// Corte do nome em `createWorkspace` (`slice(0, 64)` em unidades UTF-16).
pub const MAX_WORKSPACE_NAME_UNITS: usize = 64;

/// Corte da descrição em `createWorkspace` (`slice(0, 220)`).
pub const MAX_WORKSPACE_DESCRIPTION_UNITS: usize = 220;

/// Corte da base do slug ao desempatar (`baseSlug.slice(0, 28)`).
pub const MAX_SLUG_BASE_UNITS: usize = 28;

const LIST_WORKSPACES_SQL: &str = "SELECT * FROM agent_workspaces \
     WHERE owner_user_id = ?1 ORDER BY is_active DESC, created_at ASC";

const SELECT_WORKSPACE_BY_SLUG_SQL: &str =
    "SELECT slug, name, owner_user_id FROM agent_workspaces WHERE slug = ?1";

const WORKSPACE_SLUG_EXISTS_SQL: &str = "SELECT 1 FROM agent_workspaces WHERE slug = ?1 LIMIT 1";

const INSERT_WORKSPACE_SQL: &str = "INSERT INTO agent_workspaces \
     (slug, owner_user_id, name, description, storage_subdir, db_filename, is_active, created_at, updated_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, 'state.db', ?6, ?7, ?8)";

const DEACTIVATE_OWNER_WORKSPACES_SQL: &str =
    "UPDATE agent_workspaces SET is_active = 0 WHERE owner_user_id = ?1";

const ACTIVATE_WORKSPACE_SQL: &str = "UPDATE agent_workspaces \
     SET is_active = 1, updated_at = ?1 WHERE slug = ?2 AND owner_user_id = ?3";

const COUNT_OWNER_WORKSPACES_SQL: &str =
    "SELECT COUNT(*) AS total FROM agent_workspaces WHERE owner_user_id = ?1";

const INSERT_AUDIT_LOG_SQL: &str = "INSERT INTO audit_logs \
     (id, action, actor, resource, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)";

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

/// Erro do registro de perfis: regra de negócio com a mensagem do Node,
/// caminho fora do confinamento ou falha de SQLite/armazenamento.
#[derive(Debug, thiserror::Error)]
pub enum WorkspaceRegistryError {
    /// `throw new Error(`Nenhum perfil isolado para o dono "${owner}".`)`.
    #[error("Nenhum perfil isolado para o dono \"{owner}\".")]
    NoWorkspaceForOwner {
        /// Dono normalizado usado na mensagem.
        owner: String,
    },
    /// `throw new Error(`Perfil isolado "${clean}" não encontrado.`)`.
    #[error("Perfil isolado \"{slug}\" não encontrado.")]
    WorkspaceNotFound {
        /// Slug já sanitizado.
        slug: String,
    },
    /// `throw new Error('Perfil isolado não encontrado.')` em `activateWorkspace`.
    #[error("Perfil isolado não encontrado.")]
    ActivateWorkspaceNotFound,
    /// `throw new Error('Informe um nome para o perfil isolado (mínimo 2 caracteres).')`.
    #[error("Informe um nome para o perfil isolado (mínimo 2 caracteres).")]
    InvalidWorkspaceName,
    /// Falha do store de memória do perfil (inclui confinamento de caminho).
    #[error(transparent)]
    Memory(#[from] WorkspaceMemoryError),
    /// Falha do driver SQLite local.
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    /// Falha do acesso compartilhado ao SQLite.
    #[error(transparent)]
    Storage(#[from] StorageError),
}

/// Resultado das operações do registro de perfis.
pub type WorkspaceRegistryResult<T> = Result<T, WorkspaceRegistryError>;

// ---------------------------------------------------------------------------
// Modelos
// ---------------------------------------------------------------------------

/// `AgentWorkspaceModel` de `models.ts` (linha de `agent_workspaces`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentWorkspace {
    /// Slug (chave primária; único entre todos os donos).
    pub slug: String,
    /// Dono do perfil; linhas legadas sem dono pertencem ao admin local.
    pub owner_user_id: Option<String>,
    /// Nome exibido.
    pub name: String,
    /// Descrição livre.
    pub description: String,
    /// Subdiretório relativo (`workspaces/<slug>`).
    pub storage_subdir: String,
    /// Nome do banco do perfil (`state.db`).
    pub db_filename: String,
    /// `1` quando é o perfil ativo do dono.
    pub is_active: i64,
    /// Criação (ISO, milissegundos).
    pub created_at: String,
    /// Última atualização (ISO, milissegundos).
    pub updated_at: String,
}

/// Retorno de [`WorkspaceRegistry::list_workspaces`]
/// (`{ activeSlug, workspaces }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceList {
    /// Slug do perfil ativo (ou do primeiro perfil, ou `default` sem linhas).
    pub active_slug: String,
    /// Linhas do dono em `is_active DESC, created_at ASC`.
    pub workspaces: Vec<AgentWorkspace>,
}

/// Retorno de [`WorkspaceRegistry::create_workspace`]
/// (`{ created, activeSlug, workspaces }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCreated {
    /// Linha recém-criada.
    pub created: AgentWorkspace,
    /// Slug ativo do dono após a criação.
    pub active_slug: String,
    /// Listagem do dono após a criação.
    pub workspaces: Vec<AgentWorkspace>,
}

/// Retorno de [`WorkspaceRegistry::activate_workspace`]
/// (`{ active, activeSlug, workspaces }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceActivated {
    /// Linha ativada.
    pub active: AgentWorkspace,
    /// Slug ativo do dono após a ativação.
    pub active_slug: String,
    /// Listagem do dono após a ativação.
    pub workspaces: Vec<AgentWorkspace>,
}

/// Entrada de [`WorkspaceRegistry::create_workspace`].
#[derive(Debug, Clone, Default)]
pub struct CreateWorkspaceInput {
    /// Nome (trim + corte de 64 unidades; mínimo 2).
    pub name: String,
    /// Descrição (trim + corte de 220; vazia cai para o texto padrão).
    pub description: Option<String>,
    /// Slug desejado; vazio/ausente deriva do nome.
    pub slug: Option<String>,
    /// Dono; vazio/ausente vira o admin local.
    pub owner_user_id: Option<String>,
}

// ---------------------------------------------------------------------------
// Registro
// ---------------------------------------------------------------------------

/// Repositório de perfis isolados sobre uma conexão SQLite injetada.
///
/// Não abre caminho fixo nem guarda estado global: o chamador entrega a
/// conexão do `brain.db` (read-only no runtime padrão; gravável em teste ou sob
/// o lease do escritor único) e a raiz de workspaces.
#[derive(Debug)]
pub struct WorkspaceRegistry {
    conn: Connection,
    workspaces_dir: PathBuf,
    assistant_name: String,
}

impl WorkspaceRegistry {
    /// Cria o registro com o nome de assistente default (`Calmon IA`).
    pub fn new(conn: Connection, workspaces_dir: impl AsRef<Path>) -> Self {
        Self {
            conn,
            workspaces_dir: workspaces_dir.as_ref().to_path_buf(),
            assistant_name: DEFAULT_ASSISTANT_NAME.to_owned(),
        }
    }

    /// Abre o `brain.db` gravável em `path` (runtime), com o nome de assistente default.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn open(
        path: impl AsRef<Path>,
        workspaces_dir: impl AsRef<Path>,
    ) -> Result<Self, StorageError> {
        let conn = crate::write_support::open_writable(path)?;
        Ok(Self::new(conn, workspaces_dir))
    }

    /// Cria o registro injetando o nome do assistente
    /// (`getIdentity().assistant_name`); vazio cai para o default.
    pub fn with_assistant_name(
        conn: Connection,
        workspaces_dir: impl AsRef<Path>,
        assistant_name: impl Into<String>,
    ) -> Self {
        let assistant_name = assistant_name.into();
        let assistant_name = if assistant_name.is_empty() {
            DEFAULT_ASSISTANT_NAME.to_owned()
        } else {
            assistant_name
        };
        Self {
            conn,
            workspaces_dir: workspaces_dir.as_ref().to_path_buf(),
            assistant_name,
        }
    }

    /// Conexão SQLite subjacente (testes/equivalência).
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// Raiz dos diretórios de perfil (no Node, `<dataDir>/workspaces`).
    pub fn workspaces_dir(&self) -> &Path {
        &self.workspaces_dir
    }

    /// Nome do assistente usado no seed dos Markdown.
    pub fn assistant_name(&self) -> &str {
        &self.assistant_name
    }

    // --------------------------------------------------------------- leituras

    /// `listWorkspaces(ownerUserId = 'admin')`.
    ///
    /// Ordena por `is_active DESC, created_at ASC`; o slug ativo é o primeiro
    /// perfil ativo ou, sem nenhum, o primeiro da lista (`default` sem linhas).
    pub fn list_workspaces(&self, owner_user_id: &str) -> WorkspaceRegistryResult<WorkspaceList> {
        let owner = normalize_owner_user_id(owner_user_id);
        let mut statement = self.conn.prepare(LIST_WORKSPACES_SQL)?;
        let rows = statement.query_map(params![owner], map_workspace)?;
        let workspaces = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let active = workspaces
            .iter()
            .find(|workspace| workspace.is_active == 1)
            .or_else(|| workspaces.first());
        let active_slug = active
            .map(|workspace| workspace.slug.clone())
            .unwrap_or_else(|| DEFAULT_WORKSPACE_SLUG.to_owned());
        Ok(WorkspaceList {
            active_slug,
            workspaces,
        })
    }

    /// `getActiveWorkspace(ownerUserId = 'admin')`.
    ///
    /// Sem nenhum perfil para o dono, devolve a mensagem literal do Node.
    pub fn get_active_workspace(
        &self,
        owner_user_id: &str,
    ) -> WorkspaceRegistryResult<AgentWorkspace> {
        let owner = normalize_owner_user_id(owner_user_id);
        let listed = self.list_workspaces(&owner)?;
        let active = listed
            .workspaces
            .iter()
            .find(|workspace| workspace.slug == listed.active_slug)
            .or_else(|| listed.workspaces.first());
        active
            .cloned()
            .ok_or(WorkspaceRegistryError::NoWorkspaceForOwner { owner })
    }

    // ------------------------------------------------------ aberturas no disco

    /// Abre um workspace já existente sem adquirir lease de escrita nem inicializá-lo.
    pub fn get_workspace_store_read_only(
        &self,
        slug: &str,
        owner_user_id: Option<&str>,
    ) -> WorkspaceRegistryResult<crate::workspace_memory::WorkspaceMemoryStore> {
        let clean = crate::workspace_memory::sanitize_workspace_slug(slug);
        let owner = owner_user_id.map(normalize_owner_user_id);
        let row = self
            .conn
            .query_row(SELECT_WORKSPACE_BY_SLUG_SQL, params![clean], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .optional()?;
        let Some((row_slug, name, row_owner)) = row else {
            return Err(WorkspaceRegistryError::WorkspaceNotFound { slug: clean });
        };
        if let Some(owner) = owner.as_deref() {
            if normalize_owner_user_id(row_owner.as_deref().unwrap_or("")) != owner {
                return Err(WorkspaceRegistryError::WorkspaceNotFound { slug: clean });
            }
        }
        Ok(
            crate::workspace_memory::WorkspaceMemoryStore::open_read_only(
                &self.workspaces_dir,
                &row_slug,
                &name,
                Some(self.assistant_name.as_str()),
            )?,
        )
    }

    /// Abre somente para leitura o workspace ativo de um dono.
    pub fn get_active_workspace_store_read_only(
        &self,
        owner_user_id: &str,
    ) -> WorkspaceRegistryResult<crate::workspace_memory::WorkspaceMemoryStore> {
        let owner = normalize_owner_user_id(owner_user_id);
        let active = self.get_active_workspace(&owner)?;
        self.get_workspace_store_read_only(&active.slug, Some(&owner))
    }

    /// `getWorkspaceStore(slug, ownerUserId?)`.
    ///
    /// Sanitiza o slug, resolve a linha e abre
    /// `<raiz de workspaces>/<slug>/state.db` via `WorkspaceMemoryStore`.
    /// Com dono informado, outro dono falha como se o perfil não existisse.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn get_workspace_store(
        &self,
        slug: &str,
        owner_user_id: Option<&str>,
    ) -> WorkspaceRegistryResult<WorkspaceMemoryStore> {
        let clean = sanitize_workspace_slug(slug);
        let owner = owner_user_id.map(normalize_owner_user_id);

        let row = self
            .conn
            .query_row(SELECT_WORKSPACE_BY_SLUG_SQL, params![clean], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .optional()?;

        let Some((row_slug, name, row_owner)) = row else {
            return Err(WorkspaceRegistryError::WorkspaceNotFound { slug: clean });
        };
        if let Some(owner) = owner.as_deref() {
            if normalize_owner_user_id(row_owner.as_deref().unwrap_or("")) != owner {
                // Não revela conteúdo de outro dono; falha como se não existisse.
                return Err(WorkspaceRegistryError::WorkspaceNotFound { slug: clean });
            }
        }

        Ok(WorkspaceMemoryStore::open(
            &self.workspaces_dir,
            &row_slug,
            &name,
            Some(self.assistant_name.as_str()),
        )?)
    }

    /// `getActiveWorkspaceStore(ownerUserId = 'admin')`.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn get_active_workspace_store(
        &self,
        owner_user_id: &str,
    ) -> WorkspaceRegistryResult<WorkspaceMemoryStore> {
        let owner = normalize_owner_user_id(owner_user_id);
        let active = self.get_active_workspace(&owner)?;
        self.get_workspace_store(&active.slug, Some(&owner))
    }

    // -------------------------------------------------------------- mutações

    /// `createWorkspace(input)`.
    ///
    /// Valida o nome, desempata o slug globalmente, insere a linha, inicializa
    /// `state.db` + Markdown do perfil e audita a criação.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn create_workspace(
        &self,
        input: CreateWorkspaceInput,
    ) -> WorkspaceRegistryResult<WorkspaceCreated> {
        let owner = normalize_owner_user_id(input.owner_user_id.as_deref().unwrap_or(""));
        let name = js_slice(js_trim(&input.name), MAX_WORKSPACE_NAME_UNITS);
        if js_len(&name) < 2 {
            return Err(WorkspaceRegistryError::InvalidWorkspaceName);
        }

        let slug_source = match input.slug.as_deref() {
            Some(slug) if !slug.is_empty() => slug,
            _ => name.as_str(),
        };
        let base_slug = sanitize_workspace_slug(slug_source);
        let mut slug = base_slug.clone();
        let mut suffix: u64 = 2;
        while self.workspace_slug_exists(&slug)? {
            slug = format!("{}-{}", js_slice(&base_slug, MAX_SLUG_BASE_UNITS), suffix);
            suffix += 1;
        }

        // Garante confinamento estrito do diretório do perfil.
        resolve_confined_path(&self.workspaces_dir, &[&slug])?;

        let description = workspace_description(input.description.as_deref(), &name);
        let storage_subdir = format!("workspaces/{slug}");
        let now = self.now_iso()?;

        self.conn.execute(
            INSERT_WORKSPACE_SQL,
            params![slug, owner, name, description, storage_subdir, 0, now, now],
        )?;

        // Inicializa imediatamente state.db + SOUL.md / MEMORY.md / USER.md.
        self.get_workspace_store(&slug, Some(&owner))?;

        self.append_audit_log(
            "brain.workspace.created",
            &owner,
            &slug,
            &format!("Perfil isolado \"{name}\" criado em workspaces/{slug}/state.db"),
        )?;

        let listed = self.list_workspaces(&owner)?;
        let created = listed
            .workspaces
            .iter()
            .find(|workspace| workspace.slug == slug)
            .cloned()
            .ok_or_else(|| WorkspaceRegistryError::WorkspaceNotFound { slug: slug.clone() })?;
        Ok(WorkspaceCreated {
            created,
            active_slug: listed.active_slug,
            workspaces: listed.workspaces,
        })
    }

    /// `activateWorkspace(slug, ownerUserId = 'admin')`.
    ///
    /// Só alterna o perfil ativo do próprio dono, numa `BEGIN IMMEDIATE`;
    /// depois abre o store e audita a ativação.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn activate_workspace(
        &self,
        slug: &str,
        owner_user_id: &str,
    ) -> WorkspaceRegistryResult<WorkspaceActivated> {
        let owner = normalize_owner_user_id(owner_user_id);
        let clean = sanitize_workspace_slug(slug);
        let existing = self
            .conn
            .query_row(SELECT_WORKSPACE_BY_SLUG_SQL, params![clean], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .optional()?;
        let Some((_, name, row_owner)) = existing else {
            return Err(WorkspaceRegistryError::ActivateWorkspaceNotFound);
        };
        if normalize_owner_user_id(row_owner.as_deref().unwrap_or("")) != owner {
            return Err(WorkspaceRegistryError::ActivateWorkspaceNotFound);
        }

        let now = self.now_iso()?;
        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .execute(DEACTIVATE_OWNER_WORKSPACES_SQL, params![owner])?;
        self.conn
            .execute(ACTIVATE_WORKSPACE_SQL, params![now, clean, owner])?;
        tx.commit()?;

        self.get_workspace_store(&clean, Some(&owner))?;
        self.append_audit_log(
            "brain.workspace.activated",
            &owner,
            &clean,
            &format!("Perfil isolado ativo alterado para \"{name}\""),
        )?;

        let listed = self.list_workspaces(&owner)?;
        let active = listed
            .workspaces
            .iter()
            .find(|workspace| workspace.slug == clean)
            .cloned()
            .ok_or(WorkspaceRegistryError::ActivateWorkspaceNotFound)?;
        Ok(WorkspaceActivated {
            active,
            active_slug: listed.active_slug,
            workspaces: listed.workspaces,
        })
    }

    /// Parte de perfis de `ensureDefaultWorkspaceAndMcp()`.
    ///
    /// Semeia `default`/`Perfil Principal` para o admin local quando ele não
    /// tem nenhum perfil e garante a inicialização em disco do ativo. O
    /// seeding dos servidores MCP embutidos fica para a fatia de MCP.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn ensure_default_workspace(&self) -> WorkspaceRegistryResult<()> {
        let now = self.now_iso()?;
        let count: i64 = self.conn.query_row(
            COUNT_OWNER_WORKSPACES_SQL,
            params![LEGACY_OWNER_USER_ID],
            |row| row.get(0),
        )?;
        if count == 0 {
            self.conn.execute(
                INSERT_WORKSPACE_SQL,
                params![
                    DEFAULT_WORKSPACE_SLUG,
                    LEGACY_OWNER_USER_ID,
                    DEFAULT_WORKSPACE_NAME,
                    DEFAULT_WORKSPACE_DESCRIPTION,
                    "workspaces/default",
                    1,
                    now,
                    now
                ],
            )?;
        }
        // Garante inicialização em disco do workspace ativo.
        self.get_active_workspace_store(LEGACY_OWNER_USER_ID)?;
        Ok(())
    }

    // --------------------------------------------------------------- internos

    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn workspace_slug_exists(&self, slug: &str) -> rusqlite::Result<bool> {
        Ok(self
            .conn
            .query_row(WORKSPACE_SLUG_EXISTS_SQL, params![slug], |_| Ok(()))
            .optional()?
            .is_some())
    }

    /// `nowIso()`: `new Date().toISOString()` com milissegundos.
    fn now_iso(&self) -> rusqlite::Result<String> {
        self.conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })
    }

    /// `appendAuditLog({ action, actor, resource, detail })` do store.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn append_audit_log(
        &self,
        action: &str,
        actor: &str,
        resource: &str,
        detail: &str,
    ) -> WorkspaceRegistryResult<()> {
        let now = self.now_iso()?;
        let actor = if actor.is_empty() { "system" } else { actor };
        self.conn.execute(
            INSERT_AUDIT_LOG_SQL,
            params![next_audit_id(), action, actor, resource, detail, now],
        )?;
        Ok(())
    }
}

/// `rowToWorkspace` (`SELECT *` de `agent_workspaces`).
fn map_workspace(row: &Row<'_>) -> rusqlite::Result<AgentWorkspace> {
    Ok(AgentWorkspace {
        slug: row.get("slug")?,
        owner_user_id: row.get("owner_user_id")?,
        name: row.get("name")?,
        description: row.get("description")?,
        storage_subdir: row.get("storage_subdir")?,
        db_filename: row.get("db_filename")?,
        is_active: row.get("is_active")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// `String(input.description || '').trim().slice(0, 220) || default`.
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn workspace_description(raw: Option<&str>, name: &str) -> String {
    let sliced = js_slice(js_trim(raw.unwrap_or("")), MAX_WORKSPACE_DESCRIPTION_UNITS);
    if sliced.is_empty() {
        format!(
            "Ambiente isolado \"{name}\" com banco SQLite WAL próprio e arquivos Markdown dedicados."
        )
    } else {
        sliced
    }
}

/// `aud_<Date.now() em base36>_<8 bytes em hex>` do Node.
///
/// O sufixo vem de SHA-256 (nanossegundos + contador + pid), como em
/// `vault.rs`: único o bastante para a auditoria, sem RNG criptográfico.
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
fn next_audit_id() -> String {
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
    let hex: String = digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("aud_{}_{}", base36(nanos / 1_000_000), hex)
}

/// `number.toString(36)`.
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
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

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Schema mínimo do `brain.db` já migrado (011/012), só com as tabelas que
    /// este fluxo usa. Nunca abre o banco real.
    const FIXTURE_SCHEMA: &str = r#"
CREATE TABLE agent_workspaces (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  storage_subdir TEXT NOT NULL,
  db_filename TEXT NOT NULL DEFAULT 'state.db',
  is_active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  owner_user_id TEXT NOT NULL DEFAULT 'admin'
);
CREATE INDEX idx_agent_workspaces_owner_active ON agent_workspaces(owner_user_id, is_active);
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system',
  resource TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
"#;

    fn fixture() -> (tempfile::TempDir, WorkspaceRegistry) {
        fixture_with_assistant(DEFAULT_ASSISTANT_NAME)
    }

    fn fixture_with_assistant(assistant_name: &str) -> (tempfile::TempDir, WorkspaceRegistry) {
        let dir = tempfile::tempdir().expect("tempdir");
        let workspaces_dir = dir.path().join("workspaces");
        std::fs::create_dir_all(&workspaces_dir).expect("criar raiz de workspaces");
        let conn = Connection::open(dir.path().join("brain.db")).expect("abrir fixture");
        conn.execute_batch(FIXTURE_SCHEMA)
            .expect("schema da fixture");
        let registry =
            WorkspaceRegistry::with_assistant_name(conn, &workspaces_dir, assistant_name);
        (dir, registry)
    }

    fn seed_workspace(
        registry: &WorkspaceRegistry,
        slug: &str,
        owner: &str,
        name: &str,
        is_active: i64,
        created_at: &str,
    ) {
        registry
            .connection()
            .execute(
                "INSERT INTO agent_workspaces
                   (slug, owner_user_id, name, description, storage_subdir, db_filename, is_active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '', ?4, 'state.db', ?5, ?6, ?6)",
                params![slug, owner, name, format!("workspaces/{slug}"), is_active, created_at],
            )
            .expect("semear workspace");
    }

    fn slugs(list: &WorkspaceList) -> Vec<&str> {
        list.workspaces
            .iter()
            .map(|workspace| workspace.slug.as_str())
            .collect()
    }

    /// `WorkspaceMemoryStore` não implementa `Debug`; evita `unwrap_err`.
    fn expect_store_err(
        result: WorkspaceRegistryResult<WorkspaceMemoryStore>,
    ) -> WorkspaceRegistryError {
        match result {
            Ok(_) => panic!("a abertura do store deveria falhar"),
            Err(err) => err,
        }
    }

    fn is_active_of(registry: &WorkspaceRegistry, slug: &str) -> i64 {
        registry
            .connection()
            .query_row(
                "SELECT is_active FROM agent_workspaces WHERE slug = ?1",
                params![slug],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn lista_ordena_por_ativo_e_criacao_e_isola_por_dono() {
        let (_dir, registry) = fixture();
        seed_workspace(
            &registry,
            "beta",
            "admin",
            "Beta",
            0,
            "2025-02-01T00:00:00.000Z",
        );
        seed_workspace(
            &registry,
            "default",
            "admin",
            "Principal",
            1,
            "2026-03-01T00:00:00.000Z",
        );
        seed_workspace(
            &registry,
            "alpha",
            "admin",
            "Alpha",
            0,
            "2024-01-01T00:00:00.000Z",
        );
        seed_workspace(
            &registry,
            "alheio",
            "bob",
            "Alheio",
            1,
            "2024-01-01T00:00:00.000Z",
        );

        let listed = registry.list_workspaces("admin").unwrap();
        assert_eq!(listed.active_slug, "default");
        // is_active DESC primeiro; depois created_at ASC.
        assert_eq!(slugs(&listed), vec!["default", "alpha", "beta"]);
        assert_eq!(
            registry.get_active_workspace("admin").unwrap().slug,
            "default"
        );

        assert_eq!(
            slugs(&registry.list_workspaces("bob").unwrap()),
            vec!["alheio"]
        );
        let vazio = registry.list_workspaces("carol").unwrap();
        assert!(vazio.workspaces.is_empty());
        assert_eq!(vazio.active_slug, DEFAULT_WORKSPACE_SLUG);

        // String vazia normaliza para o admin local, como no Node.
        assert_eq!(
            slugs(&registry.list_workspaces("  ").unwrap()),
            vec!["default", "alpha", "beta"]
        );
    }

    #[test]
    fn sem_ativo_cai_para_o_primeiro_perfil() {
        let (_dir, registry) = fixture();
        seed_workspace(
            &registry,
            "beta",
            "admin",
            "Beta",
            0,
            "2025-02-01T00:00:00.000Z",
        );
        seed_workspace(
            &registry,
            "alpha",
            "admin",
            "Alpha",
            0,
            "2024-01-01T00:00:00.000Z",
        );

        let listed = registry.list_workspaces("admin").unwrap();
        assert_eq!(listed.active_slug, "alpha");
        assert_eq!(
            registry.get_active_workspace("admin").unwrap().slug,
            "alpha"
        );
    }

    #[test]
    fn dono_sem_perfil_retorna_mensagem_do_node() {
        let (_dir, registry) = fixture();
        let err = registry.get_active_workspace("carol").unwrap_err();
        assert!(matches!(
            err,
            WorkspaceRegistryError::NoWorkspaceForOwner { .. }
        ));
        assert_eq!(
            err.to_string(),
            "Nenhum perfil isolado para o dono \"carol\"."
        );
    }

    #[test]
    fn cria_workspace_com_slug_unico_diretorio_e_auditoria() {
        let (_dir, registry) = fixture();

        let created = registry
            .create_workspace(CreateWorkspaceInput {
                name: "  Alice Labs  ".to_owned(),
                owner_user_id: Some("alice".to_owned()),
                ..CreateWorkspaceInput::default()
            })
            .unwrap();
        assert_eq!(created.created.slug, "alice-labs");
        assert_eq!(created.created.name, "Alice Labs");
        assert_eq!(created.created.owner_user_id.as_deref(), Some("alice"));
        assert_eq!(created.created.is_active, 0);
        assert_eq!(created.created.db_filename, DB_FILENAME);
        assert_eq!(created.created.storage_subdir, "workspaces/alice-labs");
        assert_eq!(created.created.description, "Ambiente isolado \"Alice Labs\" com banco SQLite WAL próprio e arquivos Markdown dedicados.");
        // Única linha do dono: o fallback `rows[0]` vira o slug ativo.
        assert_eq!(created.active_slug, "alice-labs");
        assert_eq!(
            slugs(&WorkspaceList {
                active_slug: created.active_slug.clone(),
                workspaces: created.workspaces.clone(),
            }),
            vec!["alice-labs"]
        );

        let workspace_dir = registry.workspaces_dir().join("alice-labs");
        assert!(workspace_dir.join("state.db").exists());
        assert!(workspace_dir.join("SOUL.md").exists());
        assert!(workspace_dir.join("MEMORY.md").exists());
        assert!(workspace_dir.join("USER.md").exists());

        let (action, actor, resource): (String, String, String) = registry
            .connection()
            .query_row(
                "SELECT action, actor, resource FROM audit_logs",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(action, "brain.workspace.created");
        assert_eq!(actor, "alice");
        assert_eq!(resource, "alice-labs");

        // Colisão de slug é global e acrescenta sufixo numérico.
        let second = registry
            .create_workspace(CreateWorkspaceInput {
                name: "Alice Labs".to_owned(),
                owner_user_id: Some("alice".to_owned()),
                ..CreateWorkspaceInput::default()
            })
            .unwrap();
        assert_eq!(second.created.slug, "alice-labs-2");
        let third = registry
            .create_workspace(CreateWorkspaceInput {
                name: "Alice Labs".to_owned(),
                owner_user_id: Some("alice".to_owned()),
                ..CreateWorkspaceInput::default()
            })
            .unwrap();
        assert_eq!(third.created.slug, "alice-labs-3");

        // Cada dono só enxerga os próprios perfis.
        assert!(registry
            .list_workspaces("admin")
            .unwrap()
            .workspaces
            .is_empty());
        assert_eq!(
            registry.list_workspaces("alice").unwrap().workspaces.len(),
            3
        );
    }

    #[test]
    fn cria_workspace_valida_nome_e_aplica_cortes_utf16() {
        let (_dir, registry) = fixture();

        let err = registry
            .create_workspace(CreateWorkspaceInput {
                name: " x ".to_owned(),
                ..CreateWorkspaceInput::default()
            })
            .unwrap_err();
        assert!(matches!(err, WorkspaceRegistryError::InvalidWorkspaceName));
        assert_eq!(
            err.to_string(),
            "Informe um nome para o perfil isolado (mínimo 2 caracteres)."
        );

        let created = registry
            .create_workspace(CreateWorkspaceInput {
                name: "á".repeat(MAX_WORKSPACE_NAME_UNITS + 6),
                description: Some("d".repeat(MAX_WORKSPACE_DESCRIPTION_UNITS + 80)),
                ..CreateWorkspaceInput::default()
            })
            .unwrap();
        assert_eq!(js_len(&created.created.name), MAX_WORKSPACE_NAME_UNITS);
        assert_eq!(
            js_len(&created.created.description),
            MAX_WORKSPACE_DESCRIPTION_UNITS
        );

        // Slug explícito também passa por sanitizeWorkspaceSlug.
        let created = registry
            .create_workspace(CreateWorkspaceInput {
                name: "Outro perfil".to_owned(),
                slug: Some("  Ágente Ção!! ".to_owned()),
                ..CreateWorkspaceInput::default()
            })
            .unwrap();
        assert_eq!(created.created.slug, "agente-cao");
    }

    #[test]
    fn ativa_apenas_o_workspace_do_proprio_dono() {
        let (_dir, registry) = fixture();
        seed_workspace(
            &registry,
            "default",
            "admin",
            "Principal",
            1,
            "2026-01-01T00:00:00.000Z",
        );
        seed_workspace(
            &registry,
            "alice-a",
            "alice",
            "Alice A",
            0,
            "2026-01-02T00:00:00.000Z",
        );
        seed_workspace(
            &registry,
            "alice-b",
            "alice",
            "Alice B",
            0,
            "2026-01-03T00:00:00.000Z",
        );

        let activated = registry.activate_workspace("alice-a", "alice").unwrap();
        assert_eq!(activated.active.slug, "alice-a");
        assert_eq!(activated.active.is_active, 1);
        assert_eq!(activated.active_slug, "alice-a");
        assert_eq!(
            registry.get_active_workspace("alice").unwrap().slug,
            "alice-a"
        );
        assert_eq!(
            registry.get_active_workspace("admin").unwrap().slug,
            "default"
        );
        assert!(registry
            .workspaces_dir()
            .join("alice-a")
            .join("state.db")
            .exists());

        // Ativar o segundo desativa o primeiro do mesmo dono.
        registry.activate_workspace("alice-b", "alice").unwrap();
        assert_eq!(is_active_of(&registry, "alice-a"), 0);
        assert_eq!(is_active_of(&registry, "alice-b"), 1);
        assert_eq!(is_active_of(&registry, "default"), 1);

        // Outro dono não ativa o perfil alheio; slug inexistente idem.
        let err = registry.activate_workspace("alice-a", "bob").unwrap_err();
        assert!(matches!(
            err,
            WorkspaceRegistryError::ActivateWorkspaceNotFound
        ));
        assert_eq!(err.to_string(), "Perfil isolado não encontrado.");
        let err = registry
            .activate_workspace("nao-existe", "alice")
            .unwrap_err();
        assert_eq!(err.to_string(), "Perfil isolado não encontrado.");

        let audit_count: i64 = registry
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM audit_logs WHERE action = 'brain.workspace.activated'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(audit_count, 2);
    }

    #[test]
    fn abre_store_do_slug_sanitizado_e_respeita_dono() {
        let (_dir, registry) = fixture_with_assistant("Assistente X");
        seed_workspace(
            &registry,
            "perfil-x",
            "admin",
            "Perfil X",
            1,
            "2026-01-01T00:00:00.000Z",
        );

        // `"  Perfil X!! "` sanitiza para `perfil-x`.
        let store = registry.get_workspace_store("  Perfil X!! ", None).unwrap();
        assert_eq!(store.slug(), "perfil-x");
        assert_eq!(
            store.workspace_dir(),
            registry.workspaces_dir().join("perfil-x")
        );
        assert!(store.db_path().ends_with(DB_FILENAME));
        assert!(store.workspace_dir().join("state.db").exists());
        let soul = store
            .get_markdown_files()
            .unwrap()
            .into_iter()
            .find(|file| file.filename == crate::workspace_memory::MemoryFilename::Soul)
            .unwrap();
        assert!(soul.content.contains("**Assistente X**"));
        drop(store);

        // Ativo do dono abre pelo mesmo caminho.
        let store = registry.get_active_workspace_store("admin").unwrap();
        assert_eq!(store.slug(), "perfil-x");
        drop(store);

        // Dono errado falha como se não existisse.
        let err = expect_store_err(registry.get_workspace_store("perfil-x", Some("bob")));
        assert!(matches!(
            err,
            WorkspaceRegistryError::WorkspaceNotFound { .. }
        ));
        assert_eq!(
            err.to_string(),
            "Perfil isolado \"perfil-x\" não encontrado."
        );

        // Slug inexistente usa o valor já sanitizado na mensagem.
        let err = expect_store_err(registry.get_workspace_store("Nao Existe!!", Some("admin")));
        assert_eq!(
            err.to_string(),
            "Perfil isolado \"nao-existe\" não encontrado."
        );
    }

    #[test]
    fn garante_workspace_default_do_admin_de_forma_idempotente() {
        let (_dir, registry) = fixture();

        registry.ensure_default_workspace().unwrap();
        let listed = registry.list_workspaces("admin").unwrap();
        assert_eq!(listed.active_slug, DEFAULT_WORKSPACE_SLUG);
        assert_eq!(listed.workspaces.len(), 1);
        assert_eq!(listed.workspaces[0].name, DEFAULT_WORKSPACE_NAME);
        assert_eq!(listed.workspaces[0].owner_user_id.as_deref(), Some("admin"));
        assert_eq!(listed.workspaces[0].is_active, 1);
        assert_eq!(listed.workspaces[0].storage_subdir, "workspaces/default");
        assert!(registry
            .workspaces_dir()
            .join(DEFAULT_WORKSPACE_SLUG)
            .join(DB_FILENAME)
            .exists());

        // Segunda chamada não duplica a linha.
        registry.ensure_default_workspace().unwrap();
        assert_eq!(
            registry.list_workspaces("admin").unwrap().workspaces.len(),
            1
        );
    }
}
