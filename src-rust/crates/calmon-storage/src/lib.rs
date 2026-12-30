//! Acesso somente leitura ao SQLite compartilhado do Calmon Studio.
//!
//! Regra de ouro da Fase 4: o Node continua sendo o único escritor do banco.
//! Este crate existe para que o lado Rust não tenha nem a possibilidade de
//! emitir DDL/DML: a conexão é aberta em modo READ-ONLY e toda query passa por
//! [`validate_read_query`] antes de chegar ao SQLite.
//!
//! A Fase 5 adiciona o coordenador de propriedade de escrita
//! ([`WriterCoordinator`]): ele só manipula arquivos de controle (lock do SO,
//! epoch, heartbeat) e nunca abre o banco para escrita. O runtime do
//! `calmon-api` continua read-only.

mod agents;
mod assistant;
mod brain;
mod brand_kits;
mod chat;
mod durable_runs;
mod error;
mod integrations;
mod knowledge;
mod maestro;
mod migrations;
mod models;
mod notebooks;
mod packs;
mod path;
mod presentations;
mod product_migrations_v6_v12;
mod query;
mod recovery;
mod security;
mod skills;
mod studio_extensions;
mod studios;
mod sync;
#[cfg(any(test, feature = "test-writable"))]
pub mod test_support;
mod vault;
mod vault_crypto;
mod voice;
mod workflows;
mod workspace;
mod workspace_memory;
mod workspace_registry;
mod write_support;
mod writer_lease;

use std::path::{Path, PathBuf};
use std::time::Duration;

use sqlx::query::Query;
use sqlx::sqlite::{SqliteArguments, SqliteConnectOptions, SqlitePoolOptions, SqliteRow};
use sqlx::{Sqlite, SqlitePool};

pub use agents::{
    agent_memory_key, infer_external_provider_from_model, is_gemini_model_id,
    is_valid_agent_role_slug, normalize_agent_role_slug, normalize_owner_user_id,
    normalize_persisted_agent_memory_entries, normalize_reference_path, split_agent_memory_key,
    AgentReference, AgentsRepository, AGENT_HISTORY_LIMIT, AGENT_MEMORIES_NAMESPACE,
    AGENT_MEMORY_KEY_SEPARATOR, AGENT_ROUTES_NAMESPACE, AGENT_VERSIONS_NAMESPACE,
    LEGACY_OWNER_USER_ID, MAX_REFERENCES_PER_AGENT, MAX_REFERENCE_BYTES,
};
pub use assistant::{
    clamp_limit, normalize_session_id, AssistantRepository, RestoreOutcome, DEFAULT_MESSAGE_LIMIT,
    DEFAULT_NOTIFICATIONS_LIMIT, DEFAULT_OFFLINE_QUEUE_LIMIT, DEFAULT_OUTBOX_LIMIT,
    DEFAULT_PRIVACY_AUDIT_LIMIT, DEFAULT_SESSIONS_LIMIT, DEFAULT_SESSION_TITLE,
    MAX_LISTED_MEMORIES, MAX_SESSION_CONTENT_CHARS,
};
pub use brain::{validate_brain_profile_url, BrainError, BrainRepository};
pub use brand_kits::{
    brand_color_slug, brand_kit_to_css, clean_brand_colors, clean_brand_components,
    clean_brand_text, clean_brand_typography, is_valid_brand_hex, next_brand_version,
    valid_brand_status, BrandKitError, BrandKitsRepository, BRAND_KITS_NAMESPACE, BRAND_STATUSES,
    MAX_BRAND_COLORS, MAX_BRAND_COMPONENTS, MAX_BRAND_KITS, MAX_BRAND_TYPOGRAPHY,
};
pub use chat::{
    chat_session_list_response, js_index_of, js_slice_range, js_trim, map_tasks_list,
    parse_json_or, ChatRepository, ChatSessionDetail, ChatSessionListRow, ChatSessionPatch,
    ChatSessionRecord, PersistChatTurnInput, PersistedTurnIds, RecordUsageLedgerInput,
    UpsertTaskRecordInput, ACTIVE_MESSAGES_LIMIT, SEARCH_LIMIT, SESSIONS_DEFAULT_LIMIT,
};
pub use durable_runs::{
    AgentRun, AgentRunStep, AppendRunStepInput, CreateAgentRunInput, DurableRunsRepository,
    RecordRunArtifactInput, RecordSandboxSessionInput, RunArtifact, SandboxSession,
    UpdateAgentRunPatch, UpdateRunStepPatch, DEFAULT_RUNS_LIMIT, DEFAULT_SANDBOX_LIMIT,
    MAX_RUNS_LIMIT, MAX_SANDBOX_LIMIT,
};
pub use error::StorageError;
pub use integrations::{
    context_token_estimate, js_to_string, IntegrationsError, IntegrationsRepository,
    CONTEXT_SETS_NAMESPACE, INTEGRATION_CONNECTORS_NAMESPACE,
};
pub use knowledge::{
    can_user_read_memory, compute_text_embedding, cosine_similarity,
    distill_conversation_to_memory, embedding_value, js_number, json_number, parse_namespace_array,
    search_brain_memories, search_knowledge_documents, tokenize_semantic_text, DistillInput,
    KnowledgeRepository, MemoryOwner, MemorySearchOptions, BRAIN_MEMORIES_NAMESPACE,
    EMBEDDING_DIMS, KNOWLEDGE_DOCS_NAMESPACE, LOAD_STATE_SQL, MAX_PERSISTED_MEMORIES,
    SECURITY_FLAGS_NAMESPACE, UPSERT_KNOWLEDGE_DOC_SQL,
};
pub use migrations::{run_migrations, Migration, MigrationReport, PRODUCT_SCHEMA_MIGRATIONS_V1_V5};
#[cfg(any(test, feature = "writer"))]
pub use migrations::{baseline_existing_schema, run_product_migrations};
#[cfg(any(test, feature = "writer"))]
pub use migrations::baseline_product_schema_after_backup;
pub use product_migrations_v6_v12::{AddedColumn, GuardedIndex, ProductMigration, Retention, PRODUCT_SCHEMA_MIGRATIONS_V6_V12};
pub use maestro::{
    build_excel_gen_ui_dashboard, content_tokens, cosine, is_js_whitespace, js_number_json,
    js_to_fixed, maestro_playbooks, match_semantic_cache, normalize_cache_text, semantic_cache_id,
    CacheHit, CacheRow, MaestroRepository, TrigramVec, MAESTRO_PLAYBOOKS_JSON,
    SEMANTIC_CACHE_STOPWORDS,
};
pub use models::{
    external_provider, external_provider_name, normalize_provider_id, validate_provider_base_url,
    ExternalProviderMeta, ModelsRepository, ProviderVaultKeyRow, EXTERNAL_PROVIDER_IDS,
    LIST_PROVIDER_VAULT_KEYS_SQL,
};
pub use notebooks::{
    AddSourceInput, CreateDeliverableInput, CreateFolderInput, NotebookDeliverable, NotebookFolder,
    NotebookSource, NotebooksRepository,
};
pub use packs::{
    build_packs_response_payload, catalog_packs, category_label, core_always_visible_tabs,
    default_preinstalled_pack_ids, generated_pack_id, get_module_pack_by_id,
    get_unlocked_tabs_for_packs, merge_catalog_with_custom_packs, normalize_pack_slug,
    official_pack_ids, sanitize_custom_pack_input, summarize_installed_packs, PackError,
    PacksRepository, AGENTS_LIST_NAMESPACE, PACKS_CATALOG_JSON,
};
pub use path::{database_path_from_env, resolve_db_path};
pub use presentations::{
    clean_presentation_bullets, clean_presentation_text, valid_slide_layout, AddSlideOutcome,
    AiEditOutcome, AiSlideEdit, DeleteSlideOutcome, PresentationDeck, PresentationSlide,
    PresentationsRepository, UpdateSlideOutcome, DEFAULT_DECK_TITLE, DEFAULT_PRESENTATION_THEME,
    MAX_AI_INSTRUCTION, MAX_BULLET_CHARS, MAX_DECK_SUBTITLE, MAX_DECK_TITLE,
    MAX_PRESENTATION_BULLETS, MAX_PRESENTATION_DECKS, MAX_PRESENTATION_SLIDES,
    MAX_PRESENTATION_THEME, MAX_SLIDE_NOTES, MAX_SLIDE_TITLE, PRESENTATION_DECKS_NAMESPACE,
    SLIDE_LAYOUTS,
};
pub use query::{validate_read_query, Param};
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
pub use recovery::backup_verified;
#[cfg(any(test, feature = "test-writable"))]
pub use recovery::{open_with_quarantine, open_writable, QuarantineOutcome};
pub use recovery::{
    fingerprint, inspect_integrity, verify_backup, BackupReport, DatabaseFingerprint,
    IntegrityReport, TableFingerprint,
};
pub use security::{
    SecurityRepository, PERMISSIONS_MATRIX_NAMESPACE, PERMISSION_ACTIONS, PERMISSION_MODES,
    SENTINEL_INCIDENTS_NAMESPACE,
};
pub use skills::{
    AgentState, CreateSkillInput, Skill, SkillLink, SkillState, SkillSummary, SkillUpsert,
    SkillsRepository, SkillsStateInput, SkillsSyncSnapshot, SyncOutcome,
};
pub use studio_extensions::{
    evaluate_user_quota_status, extract_prompt_variables, postgres_readiness, sanitize_quota_patch,
    StudioExtensionsRepository, PGVECTOR_MIGRATION_SQL, PGVECTOR_SCHEMA_VERSION,
};
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
pub use studios::apply_ddl_and_list_tables;
pub use studios::{
    copy_database_readonly, validate_studio_ddl, CodingMessageInput, StudioDdlError,
    StudioQueryResult, StudiosRepository, APPROVALS_NAMESPACE, MOCK_ENDPOINTS_NAMESPACE,
};
pub use sync::{SyncChatSession, SyncRepository};
pub use vault::{
    sanitize_model_list, CookieVaultEntry, CookieVaultEnvelope, EncryptedVaultRecord,
    ProviderVaultKeyRecord, UpsertProviderVaultKeyInput, VaultRepoError, VaultRepository,
};
pub use vault_crypto::{
    build_secure_vault_cookie_header, decrypt_provider_secret, derive_vault_key,
    encrypt_provider_secret, encrypt_provider_secret_with_iv, js_encode_uri_component,
    mask_api_key, seal_vault_cookie_envelope, seal_vault_cookie_envelope_with_iv,
    unseal_vault_cookie_envelope, vault_key_from_env, vault_master_secret_from_env,
    vault_secret_is_usable, VaultCryptoError, VAULT_COOKIE_MAX_AGE_SECONDS, VAULT_COOKIE_NAME,
    VAULT_COOKIE_PATH, VAULT_IV_LEN, VAULT_KEY_DERIVATION_PREFIX, VAULT_KEY_MIN_SECRET_LEN,
    VAULT_SEALED_VERSION, VAULT_TAG_LEN,
};
pub use voice::{
    build_push_config_payload, mask_secret, merge_push_config, validate_safe_external_url,
    VoiceConfigError, VoiceDataError, VoiceProfile, VoiceRepository, VoiceTranscript,
    MAX_RECENT_PUSH_NOTIFICATIONS, MAX_VOICE_PROFILES_PER_USER, MAX_VOICE_PROFILE_ENGINE,
    MAX_VOICE_PROFILE_NAME, MAX_VOICE_PROFILE_SPEED, MAX_VOICE_PROFILE_VOICE_ID,
    MAX_VOICE_TRANSCRIPTS_PER_USER, MAX_VOICE_TRANSCRIPT_LANGUAGE, MAX_VOICE_TRANSCRIPT_SOURCE,
    MAX_VOICE_TRANSCRIPT_TEXT, MIN_VOICE_PROFILE_SPEED, PUSH_BRIDGE_CONFIG_NAMESPACE,
    PUSH_CHANNEL_KEYS, VOICE_DATA_SCHEMA_SQL, VOICE_PROFILES_TABLE, VOICE_TRANSCRIPTS_TABLE,
};
pub use workflows::{
    detect_deliverable_kind, js_len, js_slice, js_string, js_truthy, normalize_js_numbers,
    normalize_token, parse_workflow_prompt_to_graph, validate_cron_schedule, WorkflowError,
    WorkflowsRepository, MAX_PERSISTED_RUNS, SAVED_WORKFLOWS_NAMESPACE, WORKFLOW_RUNS_NAMESPACE,
};
pub use workspace::{
    is_hard_blocked_workspace_path, is_protected_secret_path, resolve_safe_project_path,
    WorkspaceError, WorkspaceRepository, WriteProjectFileInput, ALLOWED_IDE_EXTENSIONS,
    IDE_CHECKPOINTS_NAMESPACE, IDE_FILES_NAMESPACE, MAX_PERSISTED_CHECKPOINTS,
    PROJECT_MEMORIES_NAMESPACE, WORKSPACE_PROJECTS_NAMESPACE,
};
pub use workspace_memory::{
    AddMemoryEntryInput, ChunkInsertInput, IndexStats, MarkdownMemoryFile, MemoryEntry,
    MemoryFilename, MemoryScope, SourceType, SqliteTableStats, WorkspaceMemoryError,
    WorkspaceMemoryResult, WorkspaceMemoryStore, WORKSPACE_SQLITE_DDL,
};
pub use workspace_registry::{
    AgentWorkspace, CreateWorkspaceInput, WorkspaceActivated, WorkspaceCreated, WorkspaceList,
    WorkspaceRegistry, WorkspaceRegistryError, WorkspaceRegistryResult,
};
pub use writer_lease::{
    HandoffReport, LeaseError, LeaseMetadata, LeaseOwnerInfo, WriteGuard, WriterCoordinator,
    WriterLease, WriterMode, DEFAULT_STALE_AFTER,
};

/// Pool SQLite aberto em modo somente leitura com validação de `SELECT`.
#[derive(Debug, Clone)]
pub struct ReadOnlyDb {
    pool: SqlitePool,
    path: PathBuf,
}

impl ReadOnlyDb {
    /// Abre `path` em modo READ-ONLY com `busy_timeout` de 5 s.
    ///
    /// O arquivo precisa existir: caminho ausente vira
    /// [`StorageError::DatabaseMissing`], nunca panic.
    pub async fn connect(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let path = path.as_ref().to_path_buf();
        path::ensure_database_file(&path)?;

        let options = SqliteConnectOptions::new()
            .filename(&path)
            .read_only(true)
            // Defesa extra: mesmo que a abertura read-only mude no futuro, a
            // conexão recusa qualquer escrita.
            .pragma("query_only", "true")
            .busy_timeout(Duration::from_millis(5_000));

        // O journal WAL já é configurado pelo Node; abrir em read-only não
        // altera o journal_mode do banco.
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;

        Ok(Self { pool, path })
    }

    /// Resolve o caminho por `CALMON_SQLITE_PATH`/`SQLITE_DATA_DIR` e abre.
    pub async fn connect_from_env() -> Result<Self, StorageError> {
        Self::connect(database_path_from_env()).await
    }

    /// Caminho do banco aberto.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Executa um `SELECT` validado e devolve todas as linhas.
    pub async fn fetch_all<'q>(
        &self,
        sql: &'q str,
        params: &'q [Param],
    ) -> Result<Vec<SqliteRow>, StorageError> {
        validate_read_query(sql)?;
        bind(sqlx::query(sql), params)
            .fetch_all(&self.pool)
            .await
            .map_err(StorageError::from)
    }

    /// Executa um `SELECT` validado e devolve no máximo uma linha.
    pub async fn fetch_optional<'q>(
        &self,
        sql: &'q str,
        params: &'q [Param],
    ) -> Result<Option<SqliteRow>, StorageError> {
        validate_read_query(sql)?;
        bind(sqlx::query(sql), params)
            .fetch_optional(&self.pool)
            .await
            .map_err(StorageError::from)
    }
}

fn bind<'q>(
    mut query: Query<'q, Sqlite, SqliteArguments<'q>>,
    params: &'q [Param],
) -> Query<'q, Sqlite, SqliteArguments<'q>> {
    for param in params {
        query = match param {
            Param::Text(value) => query.bind(value),
            Param::Int(value) => query.bind(*value),
            Param::Null => query.bind(Option::<String>::None),
        };
    }
    query
}

#[cfg(test)]
mod tests {
    use super::{ReadOnlyDb, StorageError};
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use sqlx::Row;

    async fn seeded_database(dir: &std::path::Path) -> std::path::PathBuf {
        let path = dir.join("brain.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        sqlx::query("CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO notas (texto) VALUES ('linha-1')")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
        path
    }

    #[tokio::test]
    async fn le_select_em_modo_somente_leitura() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_database(dir.path()).await;
        let db = ReadOnlyDb::connect(&path).await.unwrap();

        let rows = db
            .fetch_all("SELECT id, texto FROM notas ORDER BY id", &[])
            .await
            .unwrap();

        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get::<String, _>("texto"), "linha-1");
    }

    #[tokio::test]
    async fn arquivo_ausente_retorna_erro_claro_sem_panic() {
        let dir = tempfile::tempdir().unwrap();
        let err = ReadOnlyDb::connect(dir.path().join("nao-existe.db"))
            .await
            .unwrap_err();

        assert!(matches!(err, StorageError::DatabaseMissing(_)));
        assert!(err.to_string().contains("não encontrado"));
    }

    #[tokio::test]
    async fn conexao_recusa_escrita_mesmo_sem_validacao_de_sql() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_database(dir.path()).await;
        let db = ReadOnlyDb::connect(&path).await.unwrap();

        // Acesso ao pool privado: prova que o READ-ONLY vale na camada SQLite,
        // independentemente da validação de SQL.
        let result = sqlx::query("INSERT INTO notas (texto) VALUES ('proibido')")
            .execute(&db.pool)
            .await;

        assert!(result.is_err(), "conexão read-only aceitou um INSERT");
        let rows = db
            .fetch_all("SELECT COUNT(*) AS total FROM notas", &[])
            .await
            .unwrap();
        assert_eq!(rows[0].get::<i64, _>("total"), 1);
    }

    #[tokio::test]
    async fn api_rejeita_escrita_antes_de_chegar_ao_sqlite() {
        let dir = tempfile::tempdir().unwrap();
        let path = seeded_database(dir.path()).await;
        let db = ReadOnlyDb::connect(&path).await.unwrap();

        let result = db.fetch_all("DELETE FROM notas", &[]).await;

        assert!(matches!(
            result,
            Err(StorageError::WriteQueryRejected { .. })
        ));
    }
}
