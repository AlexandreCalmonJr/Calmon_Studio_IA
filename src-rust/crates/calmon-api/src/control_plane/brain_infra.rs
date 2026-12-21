//! Diagnósticos de infraestrutura do domínio `brain` e DDL do PostgreSQL.
//!
//! Porte dos adaptadores puros de `server/infra/` usados por
//! `GET /api/v1/brain/info`, `GET /api/v1/brain/infra/diagnostics` e
//! `POST /api/v1/brain/infra/postgres/migrate`:
//!
//! - `databaseAdapter.ts`: `POSTGRES_PGVECTOR_DDL`, `parseMaskedPostgresUrl`
//!   e o formato de `DatabaseAdapterDiagnostics` dos dois adaptadores
//!   (SQLite e PostgreSQL);
//! - `queueAdapter.ts`: `parseMaskedRedisUrl` e `QueueDiagnostics`;
//! - `storageAdapter.ts`: `StorageDiagnostics` do adaptador local confinado.
//!
//! # Diferenças declaradas
//!
//! O driver PostgreSQL (`sqlx` só tem SQLite neste workspace) e o cliente
//! Redis não existem no Axum: com `DATABASE_URL`/`REDIS_URL` definidas o
//! diagnóstico descreve a configuração (motor, host mascarado) mas
//! `postgres_reachable`/`redis_reachable` ficam `null` mesmo com `probe=true`
//! (o Node sonda a rede), `pgvector_ready`/`schema_initialized` ficam `false` e
//! `POST /infra/postgres/migrate` responde 503 em vez de aplicar o schema.
//! Sem essas variáveis (o caso local-first) o diagnóstico é idêntico ao Node.
//!
//! Os contadores da fila (`active_lanes`, `pending_jobs`, `total_executed`)
//! vêm da fila serial do processo; o `DurableQueueAdapter` do Node é outra
//! instância, criada só para o diagnóstico (normalmente zerada).
//!
//! O armazenamento é sempre o adaptador local confinado: com
//! `OBJECT_STORAGE_PROVIDER`/bucket o Node reporta o adaptador S3/GCS/MinIO,
//! que não foi migrado.

use std::path::Path;

use serde_json::{json, Value};
use url::Url;

/// `POSTGRES_PGVECTOR_DDL` de `server/infra/databaseAdapter.ts` (verbatim).
pub const POSTGRES_PGVECTOR_DDL: &str = r#"-- Calmon Studio — Schema PostgreSQL 16 + pgvector (HNSW) para Escala Multi-Réplica
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent_role TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  model_used TEXT NOT NULL DEFAULT '',
  execution_mode TEXT NOT NULL DEFAULT 'hybrid',
  current_step_index INTEGER NOT NULL DEFAULT 0,
  total_steps INTEGER NOT NULL DEFAULT 0,
  final_summary TEXT NOT NULL DEFAULT '',
  checkpoint_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS agent_run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  input_summary TEXT NOT NULL DEFAULT '',
  output_summary TEXT NOT NULL DEFAULT '',
  checkpoint_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS run_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'markdown',
  mime_type TEXT NOT NULL DEFAULT 'text/plain',
  storage_driver TEXT NOT NULL DEFAULT 's3',
  storage_key TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  preview_text TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS memory_embeddings_pg (
  chunk_id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(1536) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_agent_runs_session ON agent_runs(session_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_agent_runs_user ON agent_runs(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_agent_run_steps_run ON agent_run_steps(run_id, step_index ASC);
CREATE INDEX IF NOT EXISTS idx_pg_memory_embeddings_hnsw ON memory_embeddings_pg USING hnsw (embedding vector_cosine_ops);
"#;

/// Resultado de `parseMaskedPostgresUrl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaskedPostgresUrl {
    /// Hostname da URL (o `u.hostname` do Node).
    pub host: String,
    /// Porta validada (default 5432).
    pub port: u16,
    /// Banco (path sem a barra inicial; default `calmon_brain`).
    pub database: String,
    /// `postgresql://***@{host}:{port}/{database}`.
    pub masked: String,
}

/// `parseMaskedPostgresUrl(rawUrl)` de `databaseAdapter.ts`.
///
/// `None` reproduz o `null` do Node (vazio, URL inválida, protocolo diferente
/// de `postgres:`/`postgresql:`, host ausente ou porta fora de 1..65535).
pub fn parse_masked_postgres_url(raw_url: Option<&str>) -> Option<MaskedPostgresUrl> {
    let trimmed = raw_url.unwrap_or("").trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    if parsed.scheme() != "postgres" && parsed.scheme() != "postgresql" {
        return None;
    }
    let host = node_hostname(&parsed)?;
    let port = parsed.port().unwrap_or(5432);
    if port == 0 {
        return None;
    }
    let database = {
        let path = parsed.path().trim_start_matches('/');
        if path.is_empty() {
            "calmon_brain".to_owned()
        } else {
            path.to_owned()
        }
    };
    Some(MaskedPostgresUrl {
        masked: format!("postgresql://***@{host}:{port}/{database}"),
        host,
        port,
        database,
    })
}

/// Resultado de `parseMaskedRedisUrl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaskedRedisUrl {
    /// Hostname da URL.
    pub host: String,
    /// Porta validada (default 6379).
    pub port: u16,
    /// Índice do banco (`/N` numérico; default 0).
    pub db_index: u32,
    /// `{protocol}://***@{host}:{port}` (+ `/{db}` quando `db > 0`).
    pub masked: String,
}

/// `parseMaskedRedisUrl(rawUrl)` de `queueAdapter.ts`.
pub fn parse_masked_redis_url(raw_url: Option<&str>) -> Option<MaskedRedisUrl> {
    let trimmed = raw_url.unwrap_or("").trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    let scheme = parsed.scheme();
    if scheme != "redis" && scheme != "rediss" {
        return None;
    }
    let host = node_hostname(&parsed)?;
    let port = parsed.port().unwrap_or(6379);
    if port == 0 {
        return None;
    }
    let db_segment = parsed.path().trim_start_matches('/');
    let db_index = if !db_segment.is_empty() && db_segment.chars().all(|ch| ch.is_ascii_digit()) {
        db_segment.parse::<u32>().unwrap_or(0)
    } else {
        0
    };
    Some(MaskedRedisUrl {
        masked: format!(
            "{scheme}://***@{host}:{port}{}",
            if db_index > 0 {
                format!("/{db_index}")
            } else {
                String::new()
            }
        ),
        host,
        port,
        db_index,
    })
}

/// `u.hostname` do Node: IPv6 sai entre colchetes, o resto como no `url`.
fn node_hostname(parsed: &Url) -> Option<String> {
    let host = parsed.host_str()?;
    if host.is_empty() {
        return None;
    }
    if host.contains(':') && !host.starts_with('[') {
        return Some(format!("[{host}]"));
    }
    Some(host.to_owned())
}

/// `DatabaseAdapterDiagnostics` do adaptador SQLite (`getDiagnostics`).
///
/// Com `postgres` configurado, reproduz o formato do adaptador PostgreSQL do
/// Node (motor, host mascarado), mas sem sondar a rede nem aplicar schema
/// (diferença declarada no cabeçalho do módulo).
pub fn database_diagnostics(
    journal_mode: &str,
    recoverable_runs_count: i64,
    postgres: Option<&MaskedPostgresUrl>,
) -> Value {
    match postgres {
        None => json!({
            "active_engine": "sqlite_wal",
            "engine_label": format!(
                "SQLite {} + FTS5 + Vetores (Local-First)",
                journal_mode.to_uppercase()
            ),
            "postgres_configured": false,
            "postgres_host_masked": Value::Null,
            "postgres_reachable": Value::Null,
            "postgres_version": Value::Null,
            "pgvector_ready": false,
            "schema_initialized": true,
            "sqlite_journal_mode": journal_mode,
            "sqlite_busy_timeout_ms": 5000,
            "composite_indexes_count": 14,
            "recoverable_runs_count": recoverable_runs_count,
            "last_error": Value::Null,
        }),
        Some(postgres) => json!({
            "active_engine": "postgres_pgvector",
            "engine_label": format!(
                "PostgreSQL + pgvector HNSW ({}:{})",
                postgres.host, postgres.port
            ),
            "postgres_configured": true,
            "postgres_host_masked": postgres.masked,
            "postgres_reachable": Value::Null,
            "postgres_version": Value::Null,
            "pgvector_ready": false,
            "schema_initialized": false,
            "sqlite_journal_mode": journal_mode,
            "sqlite_busy_timeout_ms": 5000,
            "composite_indexes_count": 14,
            "recoverable_runs_count": recoverable_runs_count,
            "last_error": Value::Null,
        }),
    }
}

/// `QueueDiagnostics` do `DurableQueueAdapter.getDiagnostics()`.
///
/// `redis_reachable`/`redis_latency_ms` ficam `null`: o probe real do Redis
/// continua no Express (diferença declarada).
pub fn queue_diagnostics(
    snapshot: &crate::lane_queue::LaneSnapshot,
    redis: Option<&MaskedRedisUrl>,
) -> Value {
    let is_redis = redis.is_some();
    json!({
        "driver": if is_redis { "redis_distributed" } else { "sqlite_durable" },
        "driver_label": match redis {
            Some(redis) => format!("Redis Distribuído ({}:{})", redis.host, redis.port),
            None => "Fila Durável SQLite (Serial por Sessão)".to_owned(),
        },
        "redis_configured": is_redis,
        "redis_host_masked": redis.map(|redis| redis.masked.clone()),
        "redis_reachable": Value::Null,
        "redis_latency_ms": Value::Null,
        "distributed_locks_acquired": 0,
        "fallback_count": 0,
        "active_lanes": snapshot.active_lanes,
        "pending_jobs": snapshot.pending_jobs,
        "total_executed": snapshot.total_executed,
        "durable_persistence": true,
    })
}

/// `StorageDiagnostics` do `LocalConfinedStorageAdapter.getDiagnostics()`.
pub fn storage_diagnostics(base_dir: &Path) -> Value {
    json!({
        "driver": "local_confined",
        "mode_label": "Disco Local Confinado (SHA-256)",
        "configured_provider": "local",
        "bucket": Value::Null,
        "endpoint": Value::Null,
        "region": Value::Null,
        "base_dir": base_dir.display().to_string(),
        "multi_replica_ready": false,
        "remote_reachable": Value::Null,
        "remote_synced_count": 0,
        "sigv4_enabled": false,
        "status": "ready",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_postgres_mascara_e_valida() {
        assert_eq!(parse_masked_postgres_url(None), None);
        assert_eq!(parse_masked_postgres_url(Some("   ")), None);
        assert_eq!(parse_masked_postgres_url(Some("http://host/db")), None);
        assert_eq!(
            parse_masked_postgres_url(Some("postgresql://u:p@host:0/db")),
            None
        );
        let parsed =
            parse_masked_postgres_url(Some("postgres://calmon:segredo@db.local:5433/base"))
                .unwrap();
        assert_eq!(parsed.host, "db.local");
        assert_eq!(parsed.port, 5433);
        assert_eq!(parsed.database, "base");
        assert_eq!(parsed.masked, "postgresql://***@db.local:5433/base");
        // Sem porta e sem banco: defaults 5432/calmon_brain.
        let parsed = parse_masked_postgres_url(Some("postgresql://db.local")).unwrap();
        assert_eq!(parsed.port, 5432);
        assert_eq!(parsed.database, "calmon_brain");
    }

    #[test]
    fn parse_redis_mascara_host_porta_e_db() {
        assert_eq!(parse_masked_redis_url(None), None);
        assert_eq!(parse_masked_redis_url(Some("http://x")), None);
        let parsed = parse_masked_redis_url(Some("redis://u:p@cache.local:6380/3")).unwrap();
        assert_eq!(parsed.host, "cache.local");
        assert_eq!(parsed.port, 6380);
        assert_eq!(parsed.db_index, 3);
        assert_eq!(parsed.masked, "redis://***@cache.local:6380/3");
        let parsed = parse_masked_redis_url(Some("rediss://cache.local")).unwrap();
        assert_eq!(parsed.port, 6379);
        assert_eq!(parsed.db_index, 0);
        assert_eq!(parsed.masked, "rediss://***@cache.local:6379");
        // Caminho não numérico vira db 0 (sem sufixo no mascarado).
        let parsed = parse_masked_redis_url(Some("redis://cache.local/abc")).unwrap();
        assert_eq!(parsed.db_index, 0);
        assert_eq!(parsed.masked, "redis://***@cache.local:6379");
    }

    #[test]
    fn diagnostico_do_banco_sqlite_e_postgres() {
        let sqlite = database_diagnostics("wal", 2, None);
        assert_eq!(sqlite["active_engine"], "sqlite_wal");
        assert_eq!(
            sqlite["engine_label"],
            "SQLite WAL + FTS5 + Vetores (Local-First)"
        );
        assert_eq!(sqlite["schema_initialized"], true);
        assert_eq!(sqlite["recoverable_runs_count"], 2);
        assert_eq!(sqlite["sqlite_busy_timeout_ms"], 5000);

        let postgres = parse_masked_postgres_url(Some("postgres://u:p@pg:5432/x"));
        let pg = database_diagnostics("wal", 0, postgres.as_ref());
        assert_eq!(pg["active_engine"], "postgres_pgvector");
        assert_eq!(pg["engine_label"], "PostgreSQL + pgvector HNSW (pg:5432)");
        assert_eq!(pg["postgres_host_masked"], "postgresql://***@pg:5432/x");
        assert!(pg["postgres_reachable"].is_null());
    }

    #[test]
    fn diagnostico_da_fila_e_do_armazenamento() {
        let snapshot = crate::lane_queue::LaneSnapshot {
            active_lanes: 1,
            pending_jobs: 2,
            total_executed: 3,
            lanes: Vec::new(),
        };
        let sqlite = queue_diagnostics(&snapshot, None);
        assert_eq!(sqlite["driver"], "sqlite_durable");
        assert_eq!(
            sqlite["driver_label"],
            "Fila Durável SQLite (Serial por Sessão)"
        );
        assert_eq!(sqlite["active_lanes"], 1);
        assert_eq!(sqlite["pending_jobs"], 2);
        assert_eq!(sqlite["total_executed"], 3);
        assert!(sqlite["redis_host_masked"].is_null());

        let redis = parse_masked_redis_url(Some("redis://r:6379/1"));
        let with_redis = queue_diagnostics(&snapshot, redis.as_ref());
        assert_eq!(with_redis["driver"], "redis_distributed");
        assert_eq!(with_redis["driver_label"], "Redis Distribuído (r:6379)");
        assert_eq!(with_redis["redis_configured"], true);

        let storage = storage_diagnostics(Path::new("/dados"));
        assert_eq!(storage["driver"], "local_confined");
        assert_eq!(storage["base_dir"], "/dados");
        assert_eq!(storage["status"], "ready");
    }

    #[test]
    fn ddl_pgvector_cobre_as_tabelas_do_adaptador() {
        for needle in [
            "CREATE EXTENSION IF NOT EXISTS vector;",
            "CREATE TABLE IF NOT EXISTS agent_runs",
            "CREATE TABLE IF NOT EXISTS memory_embeddings_pg",
            "USING hnsw (embedding vector_cosine_ops)",
        ] {
            assert!(POSTGRES_PGVECTOR_DDL.contains(needle), "DDL sem {needle}");
        }
    }
}
