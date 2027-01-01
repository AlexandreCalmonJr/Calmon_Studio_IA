//! Repositório do domínio piloto `skills` (Fase 5, portas G1/G2).
//!
//! As queries espelham exatamente o caminho Node:
//! - `server/brain/repos/brainTransferRepo.ts` (`syncWorkspaceSnapshot`,
//!   `exportcalmonPack`, importação de pacotes);
//! - `server/routes/skillsRouter.ts` (toggle, assign-agents, create);
//! - `server/brain/repos/maintenanceRepo.ts` (`app_state_snapshots`).
//!
//! O pool vem do chamador. Em runtime ele é sempre o [`crate::ReadOnlyDb`]
//! (somente leitura); as operações de escrita só fazem sentido com o pool
//! gravável de `test_support`, compilado apenas em teste/binário de
//! equivalência.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::write_support::ImmediateTx;
use crate::StorageError;

/// `brainTransferRepo.ts:281-284` (`exportcalmonPack`).
pub const LIST_SKILLS_SQL: &str = "SELECT id, name, description, domain, instructions \
     FROM skills ORDER BY updated_at DESC LIMIT 500";

/// Colunas persistidas de uma skill (ordem do schema em `models.ts`).
pub const GET_SKILL_SQL: &str = "SELECT id, name, origin, domain, description, instructions, \
     is_approved, updated_at, slug, version, when_to_use, keywords_json, body_markdown, \
     content_hash, blueprint_version FROM skills WHERE id = ?";

/// `brainTransferRepo.ts:124-136`.
pub const UPSERT_SKILL_SQL: &str = "INSERT INTO skills \
     (id, name, origin, domain, description, instructions, is_approved, updated_at) \
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
     ON CONFLICT(id) DO UPDATE SET \
       name = excluded.name, origin = excluded.origin, domain = excluded.domain, \
       description = excluded.description, instructions = excluded.instructions, \
       is_approved = excluded.is_approved, updated_at = excluded.updated_at";

/// `brainTransferRepo.ts:138-140`.
pub const INSERT_LINK_SQL: &str =
    "INSERT OR IGNORE INTO agent_skills (agent_role, skill_id, linked_at) VALUES (?, ?, ?)";

/// `brainTransferRepo.ts:284`.
pub const LIST_LINKS_SQL: &str = "SELECT agent_role, skill_id FROM agent_skills LIMIT ?";

/// `brainTransferRepo.ts:107-122`.
pub const UPSERT_AGENT_SQL: &str = "INSERT INTO agents \
     (role, name, handle, description, system_prompt, preferred_model, autonomy_level, \
      is_custom, installed_skills_json, version, updated_at) \
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
     ON CONFLICT(role) DO UPDATE SET \
       name = excluded.name, handle = excluded.handle, description = excluded.description, \
       system_prompt = excluded.system_prompt, preferred_model = excluded.preferred_model, \
       autonomy_level = excluded.autonomy_level, is_custom = excluded.is_custom, \
       installed_skills_json = excluded.installed_skills_json, version = excluded.version, \
       updated_at = excluded.updated_at";

/// `maintenanceRepo.ts:31-38` (namespace fixo do piloto).
pub const SAVE_SNAPSHOT_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES ('skills_list', ?, ?) \
     ON CONFLICT(namespace) DO UPDATE SET \
       payload_json = excluded.payload_json, updated_at = excluded.updated_at";

/// `maintenanceRepo.ts:41-48`.
pub const LOAD_SNAPSHOT_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'skills_list'";

/// Estado dos agentes para recalcular `installed_skills` (mesmas colunas que o
/// upsert do Node grava em `agents`).
pub const LIST_AGENTS_SQL: &str = "SELECT role, name, handle, description, system_prompt, \
     preferred_model, autonomy_level, is_custom, installed_skills_json, version, updated_at \
     FROM agents";

/// Item de `listSkills` (mesmos 5 campos e mesma ordem do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub domain: String,
    pub instructions: String,
}

/// Linha completa de `skills` como o Node a lê do SQLite.
///
/// `is_approved` é exposto como booleano (o domínio Node usa boolean); o
/// dump canônico da equivalência confere o INTEGER 0/1 armazenado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skill {
    pub id: String,
    pub name: String,
    pub origin: String,
    pub domain: String,
    pub description: String,
    pub instructions: String,
    pub is_approved: bool,
    pub updated_at: String,
    pub slug: Option<String>,
    pub version: String,
    pub when_to_use: String,
    pub keywords_json: String,
    pub body_markdown: String,
    pub content_hash: Option<String>,
    pub blueprint_version: i64,
}

/// Par (agent_role, skill_id) de `agent_skills`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillLink {
    pub agent_role: String,
    pub skill_id: String,
}

/// Entrada de `upsertSkill` (os 8 campos que o Node grava).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillUpsert {
    pub id: String,
    pub name: String,
    #[serde(default = "default_origin")]
    pub origin: String,
    #[serde(default = "default_domain")]
    pub domain: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub instructions: String,
    #[serde(default = "default_approved")]
    pub is_approved: bool,
    pub updated_at: String,
}

fn default_origin() -> String {
    "system".to_owned()
}
fn default_domain() -> String {
    "geral".to_owned()
}
fn default_approved() -> bool {
    true
}

/// Objeto de skill como o Node mantém em `serverState.skillsList`.
///
/// Campos opcionais preservam o JSON da rota (snapshot `skills_list`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkillState {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_tools: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_permissions: Option<Vec<String>>,
    #[serde(default)]
    pub assigned_agents: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    #[serde(default = "default_approved")]
    pub is_approved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_revoked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    /// Chaves desconhecidas preservadas no round-trip do snapshot: a escrita
    /// Rust não pode descartar campos que o Node mantém em `skillsList`.
    #[serde(flatten, default, skip_serializing_if = "serde_json::Map::is_empty")]
    pub extra: serde_json::Map<String, Value>,
}

impl SkillState {
    /// Mesmas regras de `brainTransferRepo.ts:190-201`.
    pub fn to_upsert(&self, now: &str) -> SkillUpsert {
        SkillUpsert {
            id: self.id.clone(),
            name: if self.name.is_empty() {
                self.id.clone()
            } else {
                self.name.clone()
            },
            origin: self.origin.clone().unwrap_or_else(default_origin),
            domain: self.domain.clone().unwrap_or_else(default_domain),
            description: self.description.clone().unwrap_or_default(),
            instructions: self.instructions.clone().unwrap_or_default(),
            is_approved: self.is_approved,
            updated_at: self.updated_at.clone().unwrap_or_else(|| now.to_owned()),
        }
    }
}

/// Objeto de agente como o Node mantém em `serverState.agentsList`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentState {
    pub role: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub handle: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub autonomy_level: Option<String>,
    #[serde(default)]
    pub is_custom: bool,
    #[serde(default)]
    pub installed_skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// Estado em memória equivalente a `serverState.skillsList/agentsList`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SkillsStateInput {
    #[serde(default)]
    pub skills: Vec<SkillState>,
    #[serde(default)]
    pub agents: Vec<AgentState>,
}

/// Entrada de `createSkill` (`skillsRouter.ts:78-99`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreateSkillInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default)]
    pub assigned_agents: Vec<String>,
    /// A rota usa `crypto.randomBytes(6)`; o harness injeta um valor estável.
    #[serde(default)]
    pub content_hash: String,
    pub now: String,
}

/// Snapshot aceito por `syncSkillsTx` (`syncWorkspaceSnapshot`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SkillsSyncSnapshot {
    #[serde(default)]
    pub agents: Vec<AgentState>,
    #[serde(default)]
    pub skills: Vec<SkillState>,
}

/// Contadores de linhas tocadas por uma sincronização.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncOutcome {
    pub agents: u64,
    pub skills: u64,
    pub links: u64,
}

/// Repositório do domínio `skills` sobre uma conexão SQLite local.
///
/// O SQLite é local (mesmo processo), então a conexão é síncrona
/// (`rusqlite`): o custo de cada statement no driver assíncrono do SQLx
/// (ida e volta pela worker thread da conexão) dominava o benchmark G4.
/// A API pública continua assíncrona para não mudar os chamadores.
#[derive(Debug)]
pub struct SkillsRepository {
    conn: Connection,
}

impl SkillsRepository {
    /// Abre o repositório em modo READ-ONLY (runtime de produção).
    ///
    /// Além do flag de abertura, liga `query_only` como o
    /// [`crate::ReadOnlyDb`]: nenhuma escrita chega ao SQLite.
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
    /// lease (`writer`, habilitado pelo calmon-api na porta G9).
    ///
    /// Reproduz os PRAGMAs de conexão do escritor Node: WAL,
    /// `synchronous=NORMAL`, `foreign_keys=ON` e `busy_timeout` de 5 s.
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

    // ---------------------------------------------------------------- leitura

    /// `SELECT id, name, description, domain, instructions ... ORDER BY updated_at DESC LIMIT 500`.
    pub async fn list_skills(&self) -> Result<Vec<SkillSummary>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_SKILLS_SQL)?;
        let rows = stmt.query_map([], |row| {
            Ok(SkillSummary {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                domain: row.get(3)?,
                instructions: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Linha completa ou `None` (mesmo `get()` do Node, que devolve `undefined`).
    pub async fn get_skill(&self, id: &str) -> Result<Option<Skill>, StorageError> {
        let mut stmt = self.conn.prepare_cached(GET_SKILL_SQL)?;
        Ok(stmt.query_row([id], map_skill).optional()?)
    }

    /// `SELECT agent_role, skill_id FROM agent_skills LIMIT ?` (sem ORDER BY, como o Node).
    pub async fn list_skill_links(&self, limit: i64) -> Result<Vec<SkillLink>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_LINKS_SQL)?;
        let rows = stmt.query_map([limit], |row| {
            Ok(SkillLink {
                agent_role: row.get(0)?,
                skill_id: row.get(1)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `loadStateNamespace('skills_list')`: JSON parseado ou `None`.
    pub async fn load_skills_snapshot(&self) -> Result<Option<Value>, StorageError> {
        let raw: Option<String> = self
            .conn
            .query_row(LOAD_SNAPSHOT_SQL, [], |row| row.get(0))
            .optional()?;
        match raw {
            None => Ok(None),
            Some(raw) if raw.is_empty() => Ok(None),
            Some(raw) => Ok(Some(serde_json::from_str(&raw)?)),
        }
    }

    // ---------------------------------------------------------------- escrita

    /// Upsert de skill (`ON CONFLICT(id) DO UPDATE`), sem apagar nada.
    pub async fn upsert_skill(&self, skill: &SkillUpsert) -> Result<(), StorageError> {
        exec_upsert_skill(&self.conn, skill)
    }

    /// `INSERT OR IGNORE`: devolve `true` se inseriu, `false` se já existia.
    pub async fn link_skill_to_agent(
        &self,
        agent_role: &str,
        skill_id: &str,
        linked_at: &str,
    ) -> Result<bool, StorageError> {
        exec_insert_link(&self.conn, agent_role, skill_id, linked_at)
    }

    /// `saveStateNamespace('skills_list', payload)`.
    pub async fn save_skills_snapshot(
        &self,
        payload: &Value,
        now: &str,
    ) -> Result<(), StorageError> {
        self.save_skills_snapshot_sync(payload, now)
    }

    /// Variante síncrona usada pelo runtime Axum sob lease (porta G9).
    pub fn save_skills_snapshot_sync(
        &self,
        payload: &Value,
        now: &str,
    ) -> Result<(), StorageError> {
        let raw = serde_json::to_string(payload)?;
        self.save_snapshot_raw(&raw, now)
    }

    /// Grava o snapshot já serializado (evita serializar duas vezes).
    fn save_snapshot_raw(&self, raw: &str, now: &str) -> Result<(), StorageError> {
        let mut stmt = self.conn.prepare_cached(SAVE_SNAPSHOT_SQL)?;
        stmt.execute(params![raw, now])?;
        Ok(())
    }

    /// Estado em memória reconstruído do snapshot `skills_list` + `agents`.
    /// É o que o Express mantém em `serverState` e o runtime Axum recarrega
    /// dentro do lease antes de cada operação de escrita.
    pub fn load_skills_state(&self) -> Result<SkillsStateInput, StorageError> {
        let skills = match self.load_snapshot_raw()? {
            None => Vec::new(),
            Some(raw) if raw.is_empty() => Vec::new(),
            Some(raw) => serde_json::from_str(&raw)?,
        };
        Ok(SkillsStateInput {
            skills,
            agents: self.list_agents()?,
        })
    }

    fn load_snapshot_raw(&self) -> Result<Option<String>, StorageError> {
        Ok(self
            .conn
            .query_row(LOAD_SNAPSHOT_SQL, [], |row| row.get(0))
            .optional()?)
    }

    /// Linhas de `agents` no formato de `serverState.agentsList`.
    pub fn list_agents(&self) -> Result<Vec<AgentState>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_AGENTS_SQL)?;
        let rows = stmt.query_map([], |row| {
            let installed: String = row.get(8)?;
            Ok(AgentState {
                role: row.get(0)?,
                name: row.get(1)?,
                handle: row.get(2)?,
                description: row.get(3)?,
                system_prompt: row.get(4)?,
                preferred_model: Some(row.get(5)?),
                autonomy_level: Some(row.get(6)?),
                is_custom: row.get::<_, i64>(7)? != 0,
                installed_skills: serde_json::from_str(&installed).unwrap_or_default(),
                version: Some(row.get(9)?),
                updated_at: Some(row.get(10)?),
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Timestamp ISO-8601 com milissegundos, no mesmo formato de `nowIso()`.
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Hex aleatório do próprio SQLite (`randomblob`), como `randomBytes(n)`.
    pub fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    /// Transação de `syncWorkspaceSnapshot`: upsert de agentes e skills +
    /// `INSERT OR IGNORE` de vínculos para papéis existentes no snapshot.
    /// Nunca apaga (quirk atual do Node: upsert-only).
    pub async fn sync_skills_tx(
        &self,
        snapshot: &SkillsSyncSnapshot,
        now: &str,
    ) -> Result<SyncOutcome, StorageError> {
        self.sync_snapshot(snapshot, now, true).await
    }

    /// Variante sem o filtro de papéis válidos: existe só para provar o
    /// rollback transacional diante de violação de FK (teste/equivalência).
    #[cfg(any(test, feature = "test-writable"))]
    pub async fn sync_skills_tx_unvalidated(
        &self,
        snapshot: &SkillsSyncSnapshot,
        now: &str,
    ) -> Result<SyncOutcome, StorageError> {
        self.sync_snapshot(snapshot, now, false).await
    }

    async fn sync_snapshot(
        &self,
        snapshot: &SkillsSyncSnapshot,
        now: &str,
        validate_roles: bool,
    ) -> Result<SyncOutcome, StorageError> {
        self.sync_parts(&snapshot.agents, &snapshot.skills, now, validate_roles)
    }

    /// Núcleo transacional compartilhado por `syncSkillsTx` e pelo `persist`:
    /// recebe fatias emprestadas para não clonar o estado inteiro a cada escrita.
    /// Usa `BEGIN IMMEDIATE` (protocolo do escritor único, ADR-008).
    fn sync_parts(
        &self,
        agents: &[AgentState],
        skills: &[SkillState],
        now: &str,
        validate_roles: bool,
    ) -> Result<SyncOutcome, StorageError> {
        let valid_roles: std::collections::HashSet<&str> = agents
            .iter()
            .filter(|agent| !agent.role.is_empty())
            .map(|agent| agent.role.as_str())
            .collect();

        let tx = ImmediateTx::begin(&self.conn)?;
        let result: Result<SyncOutcome, StorageError> = (|| {
            let mut outcome = SyncOutcome::default();
            for agent in agents {
                if agent.role.is_empty() {
                    continue;
                }
                exec_upsert_agent(&self.conn, agent, now)?;
                outcome.agents += 1;
            }
            for skill in skills {
                if skill.id.is_empty() {
                    continue;
                }
                exec_upsert_skill_state(&self.conn, skill, now)?;
                outcome.skills += 1;
                for role in &skill.assigned_agents {
                    if !validate_roles || valid_roles.contains(role.as_str()) {
                        if exec_insert_link(&self.conn, role, &skill.id, now)? {
                            outcome.links += 1;
                        }
                    }
                }
            }
            Ok(outcome)
        })();

        match result {
            Ok(outcome) => {
                tx.commit()?;
                Ok(outcome)
            }
            // `Err` deixa o guarda fazer ROLLBACK no Drop.
            Err(err) => Err(err),
        }
    }

    /// `POST /skills/create`: monta o objeto da rota, insere no início da lista,
    /// salva o snapshot `skills_list` e sincroniza a lista inteira.
    pub async fn create_skill(
        &self,
        state: &mut SkillsStateInput,
        input: &CreateSkillInput,
    ) -> Result<SkillState, StorageError> {
        self.create_skill_sync(state, input)
    }

    /// Variante síncrona usada pelo runtime Axum sob lease (porta G9).
    pub fn create_skill_sync(
        &self,
        state: &mut SkillsStateInput,
        input: &CreateSkillInput,
    ) -> Result<SkillState, StorageError> {
        let id = match &input.id {
            Some(id) if !id.is_empty() => id.clone(),
            _ => self.generate_skill_id_sync()?,
        };
        let created = SkillState {
            id,
            name: input
                .name
                .clone()
                .unwrap_or_else(|| "Nova Habilidade".to_owned()),
            version: Some("1.0.0".to_owned()),
            origin: Some("user".to_owned()),
            license: Some("Custom".to_owned()),
            description: Some(input.description.clone().unwrap_or_default()),
            domain: Some(input.domain.clone().unwrap_or_else(|| "general".to_owned())),
            allowed_tools: Some(vec!["read_file".to_owned()]),
            required_permissions: Some(vec!["skills:read".to_owned()]),
            assigned_agents: input.assigned_agents.clone(),
            content_hash: Some(input.content_hash.clone()),
            is_approved: true,
            is_revoked: Some(false),
            instructions: Some(input.instructions.clone().unwrap_or_default()),
            created_at: Some(input.now.clone()),
            updated_at: Some(input.now.clone()),
            extra: serde_json::Map::new(),
        };

        state.skills.insert(0, created.clone());
        self.persist_skills_state_sync(state, &input.now)?;
        Ok(created)
    }

    /// `POST /skills/:id/toggle`: alterna `is_approved`, atualiza `updated_at`
    /// e persiste a lista (upsert-only). `None` = 404, sem escrita.
    pub async fn toggle_approval(
        &self,
        state: &mut SkillsStateInput,
        id: &str,
        now: &str,
    ) -> Result<Option<SkillState>, StorageError> {
        self.toggle_approval_sync(state, id, now)
    }

    /// Variante síncrona usada pelo runtime Axum sob lease (porta G9).
    pub fn toggle_approval_sync(
        &self,
        state: &mut SkillsStateInput,
        id: &str,
        now: &str,
    ) -> Result<Option<SkillState>, StorageError> {
        let Some(target) = state.skills.iter_mut().find(|skill| skill.id == id) else {
            return Ok(None);
        };
        target.is_approved = !target.is_approved;
        target.updated_at = Some(now.to_owned());
        let toggled = target.clone();
        self.persist_skills_state_sync(state, now)?;
        Ok(Some(toggled))
    }

    /// `POST /skills/:id/assign-agents`: deduplica papéis, atualiza a skill,
    /// recalcula `installed_skills` de todos os agentes e persiste numa
    /// transação `skills` + `agents` + `agent_skills`.
    pub async fn assign_agents(
        &self,
        state: &mut SkillsStateInput,
        id: &str,
        roles: &[String],
        now: &str,
    ) -> Result<Option<SkillState>, StorageError> {
        self.assign_agents_sync(state, id, roles, now)
    }

    /// Variante síncrona usada pelo runtime Axum sob lease (porta G9).
    pub fn assign_agents_sync(
        &self,
        state: &mut SkillsStateInput,
        id: &str,
        roles: &[String],
        now: &str,
    ) -> Result<Option<SkillState>, StorageError> {
        let Some(target) = state.skills.iter_mut().find(|skill| skill.id == id) else {
            return Ok(None);
        };
        let mut next_roles: Vec<String> = Vec::new();
        for role in roles {
            if !next_roles.contains(role) {
                next_roles.push(role.clone());
            }
        }
        target.assigned_agents = next_roles;
        target.updated_at = Some(now.to_owned());
        let assigned = target.clone();

        for agent in &mut state.agents {
            agent.installed_skills = state
                .skills
                .iter()
                .filter(|skill| {
                    skill.is_approved
                        && skill.assigned_agents.iter().any(|role| role == &agent.role)
                })
                .map(|skill| skill.name.clone())
                .collect();
        }

        self.persist_skills_state_sync(state, now)?;
        Ok(Some(assigned))
    }

    /// `DELETE /skills/:id`: o Node só remove da lista e persiste (o sync é
    /// upsert-only, então a linha de `skills` permanece). `None` = 404.
    pub fn remove_skill_sync(
        &self,
        id: &str,
        now: &str,
    ) -> Result<Option<SkillState>, StorageError> {
        let mut state = self.load_skills_state()?;
        let Some(index) = state.skills.iter().position(|skill| skill.id == id) else {
            return Ok(None);
        };
        let removed = state.skills.remove(index);
        self.persist_skills_state_sync(&state, now)?;
        Ok(Some(removed))
    }

    /// `POST /skills/import-ecc`: insere a skill no início da lista e persiste.
    pub fn import_skill_sync(&self, skill: &SkillState, now: &str) -> Result<(), StorageError> {
        let mut state = self.load_skills_state()?;
        state.skills.insert(0, skill.clone());
        self.persist_skills_state_sync(&state, now)
    }

    /// `persistSkills()` do Node: salva o snapshot e roda `syncWorkspaceSnapshot`.
    /// Variante síncrona do runtime Axum (porta G9).
    fn persist_skills_state_sync(
        &self,
        state: &SkillsStateInput,
        now: &str,
    ) -> Result<(), StorageError> {
        // Uma única serialização (o Node faz `JSON.stringify` uma vez) e sync
        // por empréstimo, sem clonar skills/agentes a cada escrita.
        let raw = serde_json::to_string(&state.skills)?;
        self.save_snapshot_raw(&raw, now)?;
        self.sync_parts(&state.agents, &state.skills, now, true)?;
        Ok(())
    }

    /// Gera id à prova de colisão: `skill_<ms>_<8 hex>` (mesmo formato do
    /// `newSkillId()` do Node, que usa `crypto.randomBytes(4)`).
    pub async fn generate_skill_id(&self) -> Result<String, StorageError> {
        self.generate_skill_id_sync()
    }

    /// Variante síncrona de `generate_skill_id` (porta G9).
    pub fn generate_skill_id_sync(&self) -> Result<String, StorageError> {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let suffix: String =
            self.conn
                .query_row("SELECT lower(hex(randomblob(4))) AS suffix", [], |row| {
                    row.get("suffix")
                })?;
        Ok(format!("skill_{millis}_{suffix}"))
    }

    /// Semeia as skills dos estúdios (idempotente por id).
    ///
    /// Cada skill libera as ferramentas `studio.creative.*` para os agentes
    /// (todas as skills ativas do agente somam em `allowed_tools`) e orienta
    /// o agente a publicar no chat a mídia gerada. Skills já existentes não
    /// são sobrescritas para preservar edições do usuário.
    pub fn ensure_studio_skills_sync(
        &self,
        state: &mut SkillsStateInput,
        now: &str,
    ) -> Result<usize, StorageError> {
        let mut roles: Vec<String> = state
            .agents
            .iter()
            .map(|agent| agent.role.clone())
            .filter(|role| !role.is_empty())
            .collect();
        if roles.is_empty() {
            roles.push("calmon_master".to_owned());
        }
        let studio_skills = studio_skill_definitions(&roles, now);
        let mut added = 0usize;
        for skill in studio_skills {
            if state.skills.iter().any(|existing| existing.id == skill.id) {
                continue;
            }
            state.skills.push(skill);
            added += 1;
        }
        if added == 0 {
            return Ok(0);
        }
        for agent in &mut state.agents {
            agent.installed_skills = state
                .skills
                .iter()
                .filter(|skill| {
                    skill.is_approved
                        && skill
                            .assigned_agents
                            .iter()
                            .any(|role| role == &agent.role)
                })
                .map(|skill| skill.name.clone())
                .collect();
        }
        self.persist_skills_state_sync(state, now)?;
        Ok(added)
    }
}

/// Skills dos estúdios atribuídas a um papel (usado ao criar agente novo).
pub fn studio_skills_for_role(role: &str, now: &str) -> Vec<SkillState> {
    let roles = vec![role.to_owned()];
    studio_skill_definitions(&roles, now)
}

/// Definições das quatro skills dos estúdios para os papéis informados.
fn studio_skill_definitions(roles: &[String], now: &str) -> Vec<SkillState> {
    let tools_comuns = [
        "studio_creative_list",
        "studio_creative_refine",
        "studio_creative_export",
    ];
    vec![
        studio_skill_state(
            "studio_imagem",
            "Estúdio de Imagem",
            "estudio-imagem",
            "Gera imagens no Estúdio de Imagem e apresenta a mídia no chat.",
            "Quando o usuário pedir para criar, desenhar ou gerar uma imagem.",
            &["imagem", "gerar", "desenhar", "ilustração", "foto", "arte"],
            "Use as ferramentas do Estúdio de Imagem.\n1. Chame studio_creative_generate_image com prompt e aspect_ratio (1:1, 4:3, 16:9 ou 9:16).\n2. O job roda em segundo plano. Consulte studio_creative_list (kind 'image') para ver o status e o result_url.\n3. Quando houver result_url, mostre no chat com ![...](url) e diga o que foi gerado.\n4. Informe o job_id e, se falhar, o erro retornado.",
            &["studio_creative_generate_image"],
            &tools_comuns,
            roles,
            now,
        ),
        studio_skill_state(
            "studio_video",
            "Estúdio de Vídeo",
            "estudio-video",
            "Gera vídeos no Estúdio de Vídeo e apresenta a mídia no chat.",
            "Quando o usuário pedir para criar ou gerar um vídeo.",
            &["vídeo", "gerar", "animação", "clipe"],
            "Use as ferramentas do Estúdio de Vídeo.\n1. Chame studio_creative_generate_video com prompt e aspect_ratio.\n2. O job roda em segundo plano. Consulte studio_creative_list (kind 'video') para ver o status e o result_url.\n3. Quando houver result_url, mostre no chat com ![...](url) e diga o que foi gerado.\n4. Informe o job_id e o custo estimado.",
            &["studio_creative_generate_video"],
            &tools_comuns,
            roles,
            now,
        ),
        studio_skill_state(
            "studio_audio",
            "Estúdio de Voz e Música",
            "estudio-audio",
            "Gera música e áudio no Estúdio de Voz e Música e apresenta o resultado no chat.",
            "Quando o usuário pedir para gerar música, áudio ou uma faixa de voz.",
            &["música", "áudio", "voz", "faixa", "canção"],
            "Use as ferramentas do Estúdio de Voz e Música.\n1. Chame studio_creative_generate_music com o prompt.\n2. O job roda em segundo plano. Consulte studio_creative_list (kind 'music') para ver o status e o result_url.\n3. Quando houver result_url, mostre no chat com ![...](url) e diga o que foi gerado.\n4. Informe o job_id.",
            &["studio_creative_generate_music"],
            &tools_comuns,
            roles,
            now,
        ),
        studio_skill_state(
            "studio_slides",
            "Estúdio de Slides",
            "estudio-slides",
            "Gera apresentações e planilhas no Estúdio e mostra o resultado no chat.",
            "Quando o usuário pedir slides, apresentação ou planilha.",
            &["slides", "apresentação", "planilha", "tabela", "deck"],
            "Use as ferramentas do Estúdio de Slides.\n1. Chame studio_creative_generate_slides com prompt e aspect_ratio.\n2. O job roda em segundo plano. Consulte studio_creative_list (kind 'slides') para ver o status e o result_url.\n3. Quando houver result_url, mostre no chat com ![...](url) e diga o que foi gerado.\n4. Para tabelas, use studio_creative_create_spreadsheet com title, columns e rows.",
            &["studio_creative_generate_slides", "studio_creative_create_spreadsheet"],
            &tools_comuns,
            roles,
            now,
        ),
    ]
}

/// Monta uma skill de estúdio com os campos extras do catálogo.
#[allow(clippy::too_many_arguments)]
fn studio_skill_state(
    id: &str,
    name: &str,
    slug: &str,
    description: &str,
    when_to_use: &str,
    keywords: &[&str],
    instructions: &str,
    tools: &[&str],
    tools_comuns: &[&str],
    agents: &[String],
    now: &str,
) -> SkillState {
    let mut extra = serde_json::Map::new();
    extra.insert("slug".to_owned(), Value::String(slug.to_owned()));
    extra.insert(
        "when_to_use".to_owned(),
        Value::String(when_to_use.to_owned()),
    );
    extra.insert(
        "keywords_json".to_owned(),
        Value::String(serde_json::json!(keywords).to_string()),
    );
    extra.insert(
        "body_markdown".to_owned(),
        Value::String(instructions.to_owned()),
    );
    let mut allowed_tools: Vec<String> = tools.iter().map(|tool| (*tool).to_owned()).collect();
    for tool in tools_comuns {
        if !allowed_tools.iter().any(|item| item == tool) {
            allowed_tools.push((*tool).to_owned());
        }
    }
    SkillState {
        id: id.to_owned(),
        name: name.to_owned(),
        version: Some("1.0.0".to_owned()),
        origin: Some("builtin".to_owned()),
        license: Some("MIT".to_owned()),
        description: Some(description.to_owned()),
        domain: Some("creative".to_owned()),
        allowed_tools: Some(allowed_tools),
        required_permissions: Some(vec!["skills:read".to_owned()]),
        assigned_agents: agents.to_vec(),
        content_hash: Some(format!("sha256:studio_{slug}")),
        is_approved: true,
        is_revoked: Some(false),
        instructions: Some(instructions.to_owned()),
        created_at: Some(now.to_owned()),
        updated_at: Some(now.to_owned()),
        extra,
    }
}

fn map_skill(row: &rusqlite::Row<'_>) -> rusqlite::Result<Skill> {
    // Índices na ordem de `GET_SKILL_SQL`: `row.get("nome")` faria busca
    // linear de coluna por campo.
    Ok(Skill {
        id: row.get(0)?,
        name: row.get(1)?,
        origin: row.get(2)?,
        domain: row.get(3)?,
        description: row.get(4)?,
        instructions: row.get(5)?,
        is_approved: row.get::<_, i64>(6)? != 0,
        updated_at: row.get(7)?,
        slug: row.get(8)?,
        version: row.get(9)?,
        when_to_use: row.get(10)?,
        keywords_json: row.get(11)?,
        body_markdown: row.get(12)?,
        content_hash: row.get(13)?,
        blueprint_version: row.get(14)?,
    })
}

fn exec_upsert_skill(conn: &Connection, skill: &SkillUpsert) -> Result<(), StorageError> {
    let mut stmt = conn.prepare_cached(UPSERT_SKILL_SQL)?;
    stmt.execute(params![
        &skill.id,
        &skill.name,
        &skill.origin,
        &skill.domain,
        &skill.description,
        &skill.instructions,
        if skill.is_approved { 1_i64 } else { 0_i64 },
        &skill.updated_at
    ])?;
    Ok(())
}

fn exec_upsert_skill_state(
    conn: &Connection,
    skill: &SkillState,
    now: &str,
) -> Result<(), StorageError> {
    // Mesmas regras de `SkillState::to_upsert`, mas por empréstimo: evita
    // clonar instruções (que podem passar de 100 KB) a cada sincronização.
    let name = if skill.name.is_empty() {
        skill.id.as_str()
    } else {
        skill.name.as_str()
    };
    let origin = skill.origin.as_deref().unwrap_or("system");
    let domain = skill.domain.as_deref().unwrap_or("geral");
    let description = skill.description.as_deref().unwrap_or("");
    let instructions = skill.instructions.as_deref().unwrap_or("");
    let updated_at = skill.updated_at.as_deref().unwrap_or(now);
    let mut stmt = conn.prepare_cached(UPSERT_SKILL_SQL)?;
    stmt.execute(params![
        &skill.id,
        name,
        origin,
        domain,
        description,
        instructions,
        if skill.is_approved { 1_i64 } else { 0_i64 },
        updated_at
    ])?;
    Ok(())
}

fn exec_insert_link(
    conn: &Connection,
    agent_role: &str,
    skill_id: &str,
    linked_at: &str,
) -> Result<bool, StorageError> {
    let mut stmt = conn.prepare_cached(INSERT_LINK_SQL)?;
    let affected = stmt.execute(params![agent_role, skill_id, linked_at])?;
    Ok(affected == 1)
}

fn exec_upsert_agent(conn: &Connection, agent: &AgentState, now: &str) -> Result<(), StorageError> {
    // Defaults idênticos a `brainTransferRepo.ts:175-187` (valores vazios caem
    // no default, como o `||` do Node).
    let name = if agent.name.is_empty() {
        agent.role.clone()
    } else {
        agent.name.clone()
    };
    let handle = if agent.handle.is_empty() {
        format!("@{}", agent.role)
    } else {
        agent.handle.clone()
    };
    let preferred_model = agent
        .preferred_model
        .clone()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "gemini-2.5-flash".to_owned());
    let autonomy_level = agent
        .autonomy_level
        .clone()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "confirm".to_owned());
    let installed = serde_json::to_string(&agent.installed_skills)?;
    let version = match agent.version {
        Some(value) if value != 0 => value,
        _ => 1,
    };
    let updated_at = agent
        .updated_at
        .clone()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| now.to_owned());

    let mut stmt = conn.prepare_cached(UPSERT_AGENT_SQL)?;
    stmt.execute(params![
        &agent.role,
        name,
        handle,
        &agent.description,
        &agent.system_prompt,
        preferred_model,
        autonomy_level,
        if agent.is_custom { 1_i64 } else { 0_i64 },
        installed,
        version,
        updated_at
    ])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::WritableDb;
    use crate::{ReadOnlyDb, StorageError};
    use sqlx::Row;
    use tempfile::TempDir;

    /// Schema real (subset do domínio) copiado de `server/brain/models.ts`.
    const TEST_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS agents (
  role TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  preferred_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  autonomy_level TEXT NOT NULL DEFAULT 'confirm',
  is_custom INTEGER NOT NULL DEFAULT 0,
  installed_skills_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'system',
  domain TEXT NOT NULL DEFAULT 'geral',
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  is_approved INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  slug TEXT,
  version TEXT NOT NULL DEFAULT '1.0.0',
  when_to_use TEXT NOT NULL DEFAULT '',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  body_markdown TEXT NOT NULL DEFAULT '',
  content_hash TEXT,
  blueprint_version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_skills (
  agent_role TEXT NOT NULL REFERENCES agents(role) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (agent_role, skill_id)
);
CREATE TABLE IF NOT EXISTS app_state_snapshots (
  namespace TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"#;

    async fn test_db() -> (TempDir, WritableDb, SkillsRepository) {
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
        let repo = SkillsRepository::writable(db.path()).unwrap();
        (dir, db, repo)
    }

    fn skill(id: &str, name: &str, updated_at: &str) -> SkillUpsert {
        SkillUpsert {
            id: id.to_owned(),
            name: name.to_owned(),
            origin: "system".to_owned(),
            domain: "geral".to_owned(),
            description: String::new(),
            instructions: String::new(),
            is_approved: true,
            updated_at: updated_at.to_owned(),
        }
    }

    fn agent(role: &str) -> AgentState {
        AgentState {
            role: role.to_owned(),
            name: role.to_owned(),
            handle: format!("@{role}"),
            description: String::new(),
            system_prompt: String::new(),
            preferred_model: None,
            autonomy_level: None,
            is_custom: false,
            installed_skills: Vec::new(),
            version: None,
            updated_at: None,
        }
    }

    fn state_skill(id: &str, name: &str, approved: bool, agents: &[&str]) -> SkillState {
        SkillState {
            id: id.to_owned(),
            name: name.to_owned(),
            version: Some("1.0.0".to_owned()),
            origin: Some("system".to_owned()),
            license: Some("MIT".to_owned()),
            description: Some(String::new()),
            domain: Some("geral".to_owned()),
            allowed_tools: Some(vec!["read_file".to_owned()]),
            required_permissions: Some(vec!["skills:read".to_owned()]),
            assigned_agents: agents.iter().map(|role| (*role).to_owned()).collect(),
            content_hash: Some("sha256:00".to_owned()),
            is_approved: approved,
            is_revoked: Some(false),
            instructions: Some(String::new()),
            created_at: Some("2026-01-01T00:00:00.000Z".to_owned()),
            updated_at: Some("2026-01-01T00:00:00.000Z".to_owned()),
            extra: serde_json::Map::new(),
        }
    }

    #[tokio::test]
    async fn lista_por_updated_at_desc_e_get_completo() {
        let (_dir, _db, repo) = test_db().await;
        repo.upsert_skill(&skill("s1", "um", "2026-01-01T00:00:00.000Z"))
            .await
            .unwrap();
        repo.upsert_skill(&skill("s2", "dois", "2026-01-03T00:00:00.000Z"))
            .await
            .unwrap();
        repo.upsert_skill(&skill("s3", "tres", "2026-01-02T00:00:00.000Z"))
            .await
            .unwrap();

        let list = repo.list_skills().await.unwrap();
        assert_eq!(
            list.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s2", "s3", "s1"]
        );
        let full = repo.get_skill("s2").await.unwrap().unwrap();
        assert_eq!(full.name, "dois");
        assert!(full.is_approved);
        assert_eq!(full.version, "1.0.0");
    }

    #[tokio::test]
    async fn upsert_repetido_segundo_vence_sem_duplicar() {
        let (_dir, _db, repo) = test_db().await;
        repo.upsert_skill(&skill("s1", "primeiro", "2026-01-01T00:00:00.000Z"))
            .await
            .unwrap();
        let mut second = skill("s1", "segundo", "2026-01-02T00:00:00.000Z");
        second.is_approved = false;
        repo.upsert_skill(&second).await.unwrap();

        let rows = repo.list_skills().await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "segundo");
        assert!(!repo.get_skill("s1").await.unwrap().unwrap().is_approved);
    }

    #[tokio::test]
    async fn link_idempotente() {
        let (_dir, _db, repo) = test_db().await;
        repo.upsert_skill(&skill("s1", "um", "2026-01-01T00:00:00.000Z"))
            .await
            .unwrap();
        repo.connection()
            .execute(
                "INSERT INTO agents (role, name, handle, updated_at) VALUES ('a1', 'a1', '@a1', 'x')",
                [],
            )
            .unwrap();

        assert!(repo
            .link_skill_to_agent("a1", "s1", "2026-01-01T00:00:00.000Z")
            .await
            .unwrap());
        assert!(!repo
            .link_skill_to_agent("a1", "s1", "2026-01-02T00:00:00.000Z")
            .await
            .unwrap());
        let links = repo.list_skill_links(2000).await.unwrap();
        assert_eq!(links.len(), 1);
    }

    #[tokio::test]
    async fn quirk_upsert_only_nao_apaga_skill_ausente_do_snapshot() {
        let (_dir, _db, repo) = test_db().await;
        let snapshot = SkillsSyncSnapshot {
            agents: vec![agent("a1")],
            skills: vec![state_skill("s1", "um", true, &["a1"])],
        };
        repo.sync_skills_tx(&snapshot, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap();
        // Snapshot seguinte sem s1: o Node não apaga nada.
        repo.sync_skills_tx(
            &SkillsSyncSnapshot {
                agents: vec![agent("a1")],
                skills: vec![],
            },
            "2026-01-02T00:00:00.000Z",
        )
        .await
        .unwrap();
        assert!(repo.get_skill("s1").await.unwrap().is_some());
        assert_eq!(repo.list_skill_links(2000).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn cascata_de_fk_apaga_vinculos() {
        let (_dir, db, repo) = test_db().await;
        repo.upsert_skill(&skill("s1", "um", "2026-01-01T00:00:00.000Z"))
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO agents (role, name, handle, updated_at) VALUES ('a1', 'a1', '@a1', 'x')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        repo.link_skill_to_agent("a1", "s1", "x").await.unwrap();

        sqlx::query("DELETE FROM skills WHERE id = 's1'")
            .execute(db.pool())
            .await
            .unwrap();
        let row = sqlx::query("SELECT COUNT(*) AS total FROM agent_skills")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(row.get::<i64, _>("total"), 0);
    }

    #[tokio::test]
    async fn booleano_0_1_roundtrip() {
        let (_dir, db, repo) = test_db().await;
        let mut s = skill("s1", "um", "2026-01-01T00:00:00.000Z");
        s.is_approved = false;
        repo.upsert_skill(&s).await.unwrap();
        let raw = sqlx::query("SELECT is_approved FROM skills WHERE id = 's1'")
            .fetch_one(db.pool())
            .await
            .unwrap()
            .get::<i64, _>("is_approved");
        assert_eq!(raw, 0);
        assert!(!repo.get_skill("s1").await.unwrap().unwrap().is_approved);

        let toggled = repo
            .toggle_approval(
                &mut SkillsStateInput {
                    skills: vec![state_skill("s1", "um", false, &[])],
                    agents: vec![],
                },
                "s1",
                "2026-01-02T00:00:00.000Z",
            )
            .await
            .unwrap()
            .unwrap();
        assert!(toggled.is_approved);
        let raw = sqlx::query("SELECT is_approved FROM skills WHERE id = 's1'")
            .fetch_one(db.pool())
            .await
            .unwrap()
            .get::<i64, _>("is_approved");
        assert_eq!(raw, 1);
    }

    #[tokio::test]
    async fn acentos_emoji_e_texto_longo_roundtrip() {
        let (_dir, _db, repo) = test_db().await;
        let long = "instrução longa ção 🚀 ".repeat(6_000);
        let mut s = skill("s1", "Habilidade Acentuação", "2026-01-01T00:00:00.000Z");
        s.description = "descrição com acentos, emoji 🚀 e \"aspas\"".to_owned();
        s.instructions = long.clone();
        repo.upsert_skill(&s).await.unwrap();

        let full = repo.get_skill("s1").await.unwrap().unwrap();
        assert_eq!(full.name, "Habilidade Acentuação");
        assert_eq!(
            full.description,
            "descrição com acentos, emoji 🚀 e \"aspas\""
        );
        assert_eq!(full.instructions, long);
        assert!(full.instructions.len() > 100_000);
    }

    #[tokio::test]
    async fn empate_de_updated_at_mantem_ordem_estavel() {
        let (_dir, _db, repo) = test_db().await;
        for id in ["a", "b", "c"] {
            repo.upsert_skill(&skill(id, id, "2026-01-01T00:00:00.000Z"))
                .await
                .unwrap();
        }
        let first: Vec<String> = repo
            .list_skills()
            .await
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect();
        let second: Vec<String> = repo
            .list_skills()
            .await
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(first, second);
    }

    #[tokio::test]
    async fn rollback_transacional_deixa_banco_intacto() {
        let (_dir, _db, repo) = test_db().await;
        let snapshot = SkillsSyncSnapshot {
            agents: vec![agent("a1")],
            skills: vec![state_skill("s1", "um", true, &["fantasma"])],
        };
        let err = repo
            .sync_skills_tx_unvalidated(&snapshot, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap_err();
        assert!(matches!(err, StorageError::Rusqlite(_)));
        assert!(repo.get_skill("s1").await.unwrap().is_none());
        let total: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) AS total FROM agents", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 0);
    }

    #[tokio::test]
    async fn snapshot_skills_list_roundtrip() {
        let (_dir, _db, repo) = test_db().await;
        assert!(repo.load_skills_snapshot().await.unwrap().is_none());
        let payload = serde_json::json!([{ "id": "s1", "name": "çã 🚀", "is_approved": true }]);
        repo.save_skills_snapshot(&payload, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap();
        assert_eq!(repo.load_skills_snapshot().await.unwrap().unwrap(), payload);
    }

    #[tokio::test]
    async fn assign_agents_atualiza_installed_skills_e_vinculos() {
        let (_dir, db, repo) = test_db().await;
        let snapshot = SkillsSyncSnapshot {
            agents: vec![agent("a1"), agent("a2")],
            skills: vec![
                state_skill("s1", "Aprovada", true, &[]),
                state_skill("s2", "Pendente", false, &[]),
            ],
        };
        repo.sync_skills_tx(&snapshot, "2026-01-01T00:00:00.000Z")
            .await
            .unwrap();

        let mut state = SkillsStateInput {
            skills: vec![
                state_skill("s1", "Aprovada", true, &[]),
                state_skill("s2", "Pendente", false, &[]),
            ],
            agents: vec![agent("a1"), agent("a2")],
        };
        let assigned = repo
            .assign_agents(
                &mut state,
                "s1",
                &["a1".to_owned(), "a1".to_owned(), "a2".to_owned()],
                "2026-01-02T00:00:00.000Z",
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(assigned.assigned_agents, vec!["a1", "a2"]);

        let installed = sqlx::query("SELECT installed_skills_json FROM agents WHERE role = 'a1'")
            .fetch_one(db.pool())
            .await
            .unwrap()
            .get::<String, _>("installed_skills_json");
        assert_eq!(installed, "[\"Aprovada\"]");
    }

    #[tokio::test]
    async fn ids_gerados_nao_colidem() {
        let (_dir, _db, repo) = test_db().await;
        let first = repo.generate_skill_id().await.unwrap();
        let second = repo.generate_skill_id().await.unwrap();
        assert!(first.starts_with("skill_"));
        assert_ne!(first, second);
        for id in [&first, &second] {
            let (millis, suffix) = id.trim_start_matches("skill_").split_once('_').unwrap();
            assert!(millis.parse::<u128>().is_ok(), "id sem ms numérico: {id}");
            assert_eq!(suffix.len(), 8, "sufixo deve ter 8 hex: {id}");
            assert!(
                suffix.chars().all(|c| c.is_ascii_hexdigit()),
                "sufixo não-hex: {id}"
            );
        }
    }

    #[tokio::test]
    async fn create_skill_aplica_defaults_da_rota() {
        let (_dir, _db, repo) = test_db().await;
        let created = repo
            .create_skill(
                &mut SkillsStateInput::default(),
                &CreateSkillInput {
                    id: Some("skill_new".to_owned()),
                    name: None,
                    description: None,
                    domain: None,
                    instructions: None,
                    assigned_agents: vec![],
                    content_hash: "sha256:00".to_owned(),
                    now: "2026-01-01T00:00:00.000Z".to_owned(),
                },
            )
            .await
            .unwrap();
        assert_eq!(created.id, "skill_new");
        assert_eq!(created.name, "Nova Habilidade");
        assert_eq!(created.domain.as_deref(), Some("general"));
        assert_eq!(created.origin.as_deref(), Some("user"));
        let row = repo.get_skill("skill_new").await.unwrap().unwrap();
        assert_eq!(row.origin, "user");
        assert!(row.is_approved);
        assert!(repo.load_skills_snapshot().await.unwrap().is_some());
    }

    #[tokio::test]
    async fn leitura_concorrente_wal_ve_estado_anterior_ate_commit() {
        let (_dir, db, repo) = test_db().await;
        repo.upsert_skill(&skill("s1", "um", "2026-01-01T00:00:00.000Z"))
            .await
            .unwrap();

        let reader = ReadOnlyDb::connect(db.path()).await.unwrap();
        async fn count(reader: &ReadOnlyDb) -> i64 {
            let rows = reader
                .fetch_all("SELECT COUNT(*) AS total FROM skills", &[])
                .await
                .unwrap();
            rows[0].get::<i64, _>("total")
        }
        assert_eq!(count(&reader).await, 1);

        let tx = repo.conn.unchecked_transaction().unwrap();
        exec_upsert_skill(&tx, &skill("s2", "dois", "2026-01-02T00:00:00.000Z")).unwrap();
        // Transação aberta: o leitor WAL continua vendo o estado anterior.
        assert_eq!(count(&reader).await, 1);
        tx.commit().unwrap();
        assert_eq!(count(&reader).await, 2);
    }

    #[tokio::test]
    async fn read_only_recusa_escrita() {
        let (_dir, db, repo) = test_db().await;
        repo.upsert_skill(&skill("s1", "um", "2026-01-01T00:00:00.000Z"))
            .await
            .unwrap();
        let ro = SkillsRepository::read_only(db.path()).unwrap();
        assert!(ro.get_skill("s1").await.unwrap().is_some());
        let err = ro
            .upsert_skill(&skill("s2", "dois", "2026-01-02T00:00:00.000Z"))
            .await
            .unwrap_err();
        assert!(matches!(err, StorageError::Rusqlite(_)));
    }

    #[tokio::test]
    async fn skills_dos_estudios_sao_semeadas_uma_vez_e_liberam_ferramentas() {
        let (_dir, _db, repo) = test_db().await;
        repo.connection()
            .execute(
                "INSERT INTO agents (role, name, handle, updated_at) \
                 VALUES ('calmon_master', 'Maestro', '@maestro', '2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        let mut state = repo.load_skills_state().unwrap();
        let now = "2026-01-02T00:00:00.000Z";
        let added = repo.ensure_studio_skills_sync(&mut state, now).unwrap();
        assert_eq!(added, 4);
        let imagem = state
            .skills
            .iter()
            .find(|skill| skill.id == "studio_imagem")
            .expect("skill de imagem");
        assert!(imagem.is_approved);
        assert!(imagem.assigned_agents.contains(&"calmon_master".to_owned()));
        assert!(imagem
            .allowed_tools
            .as_ref()
            .unwrap()
            .contains(&"studio_creative_generate_image".to_owned()));
        assert!(state.agents[0]
            .installed_skills
            .contains(&"Estúdio de Imagem".to_owned()));
        // Segunda chamada não duplica.
        assert_eq!(repo.ensure_studio_skills_sync(&mut state, now).unwrap(), 0);
        let persisted = repo.load_skills_state().unwrap();
        assert_eq!(
            persisted
                .skills
                .iter()
                .filter(|skill| skill.id.starts_with("studio_"))
                .count(),
            4
        );
    }
}
