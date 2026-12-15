//! Escritor do domínio `skills` no runtime Axum (Fase 5, porta G9).
//!
//! Regra do ADR-008: um escritor por domínio a cada instante. Cada operação de
//! escrita faz, nesta ordem, dentro de uma única tarefa bloqueante:
//!
//! 1. adquire o lease (`WriterCoordinator::acquire`, com timeout curto);
//! 2. verifica o epoch pela guarda (`WriteGuard::check`);
//! 3. abre a conexão GRAVÁVEL do repositório;
//! 4. executa a operação do repositório (que usa `BEGIN IMMEDIATE`);
//! 5. fecha a conexão (escopo) e libera o lease.
//!
//! A conexão gravável nunca sobrevive ao lease: ela é criada depois da
//! aquisição e destruída antes do `release`. O Node continua escrevendo os
//! outros domínios com a própria conexão; o lease protege o domínio `skills`
//! entre instâncias/sessões, e o WAL + `busy_timeout` serializam escritas entre
//! processos (o lease não é global do app).
//!
//! A flag `CALMON_RUST_WRITES` (default desligada) decide se este escritor
//! existe: `CALMON_RUST_WRITES=skills` liga o domínio; qualquer outro valor
//! mantém o comportamento atual (Node é o único escritor).

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use calmon_storage::{
    database_path_from_env, LeaseError, SkillsRepository, StorageError, WriterCoordinator,
    WriterLease, WriterMode,
};
use axum::http::StatusCode;

use crate::error::ApiError;

/// Timeout curto para esperar o lease ficar livre (requisito da porta G9).
pub const DEFAULT_LEASE_TIMEOUT: Duration = Duration::from_secs(5);
/// Tempo até um lease sem heartbeat ser considerado abandonado.
pub const DEFAULT_STALE_AFTER: Duration = Duration::from_secs(10);
/// Intervalo entre tentativas de aquisição.
const ACQUIRE_RETRY: Duration = Duration::from_millis(25);

/// `CALMON_RUST_WRITES` contém `domain`? Default: desligado.
pub fn rust_writes_enabled(domain: &str) -> bool {
    std::env::var("CALMON_RUST_WRITES")
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .any(|entry| entry.eq_ignore_ascii_case(domain))
        })
        .unwrap_or(false)
}

fn env_duration(name: &str, fallback: Duration) -> Duration {
    std::env::var(name)
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|millis| *millis > 0)
        .map(Duration::from_millis)
        .unwrap_or(fallback)
}

/// Falhas da escrita sob lease.
#[derive(Debug)]
pub enum WriteError {
    /// Outra instância/sessão detém o lease além do timeout.
    Busy { retry_after_ms: u64 },
    /// O epoch da guarda não é mais o publicado no lease.
    StaleEpoch { guard_epoch: u64, current_epoch: u64 },
    /// Outra falha do coordenador (I/O, metadado, lease quiescido).
    Lease(LeaseError),
    /// Falha do repositório/SQLite.
    Storage(StorageError),
}

impl WriteError {
    fn from_lease(err: LeaseError) -> Self {
        match err {
            LeaseError::Busy {
                retry_after_ms, ..
            } => Self::Busy { retry_after_ms },
            LeaseError::StaleEpoch {
                guard_epoch,
                current_epoch,
            } => Self::StaleEpoch {
                guard_epoch,
                current_epoch,
            },
            other => Self::Lease(other),
        }
    }

    /// Envelope de erro do Express (`{detail, error, code}`).
    pub fn into_api_error(self) -> ApiError {
        match self {
            Self::Busy { retry_after_ms } => ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "writer_busy",
                format!("Escritor de skills ocupado; tente novamente em {retry_after_ms} ms."),
            ),
            Self::StaleEpoch {
                guard_epoch,
                current_epoch,
            } => ApiError::new(
                StatusCode::CONFLICT,
                "stale_epoch",
                format!("Epoch antigo: guarda {guard_epoch}, lease atual {current_epoch}."),
            ),
            Self::Lease(err) => ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "writer_lease_error",
                err.to_string(),
            ),
            Self::Storage(StorageError::DatabaseMissing(path)) => ApiError::service_unavailable(
                format!("Banco SQLite não encontrado em {}.", path.display()),
            ),
            Self::Storage(err) => {
                ApiError::internal(format!("Falha ao escrever no domínio skills: {err}"))
            }
        }
    }
}

/// Escritor do domínio `skills`: lease + conexão gravável de vida curta.
#[derive(Debug)]
pub struct SkillsWriter {
    db_path: PathBuf,
    coordinator: WriterCoordinator,
    timeout: Duration,
}

impl SkillsWriter {
    pub fn new(
        db_path: impl Into<PathBuf>,
        data_dir: impl AsRef<Path>,
        timeout: Duration,
        stale_after: Duration,
    ) -> Self {
        Self {
            db_path: db_path.into(),
            coordinator: WriterCoordinator::new(data_dir).with_stale_after(stale_after),
            timeout,
        }
    }

    /// Configura pelo ambiente quando `CALMON_RUST_WRITES=skills`.
    ///
    /// `CALMON_WRITER_LEASE_TIMEOUT_MS` (default 5000) e
    /// `CALMON_WRITER_LEASE_STALE_MS` (default 10000) ajustam o protocolo.
    pub fn from_env() -> Option<Self> {
        if !rust_writes_enabled("skills") {
            return None;
        }
        let db_path = database_path_from_env();
        let data_dir = db_path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        Some(Self::new(
            db_path,
            data_dir,
            env_duration("CALMON_WRITER_LEASE_TIMEOUT_MS", DEFAULT_LEASE_TIMEOUT),
            env_duration("CALMON_WRITER_LEASE_STALE_MS", DEFAULT_STALE_AFTER),
        ))
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Executa `op` com o lease adquirido e uma conexão gravável de vida curta.
    pub fn with_lease<T>(
        &self,
        op: impl FnOnce(&SkillsRepository) -> Result<T, StorageError>,
    ) -> Result<T, WriteError> {
        let lease = self.acquire()?;
        let guard = lease.write_guard();
        guard.check().map_err(WriteError::from_lease)?;

        let outcome = {
            let repo = SkillsRepository::writable(&self.db_path).map_err(WriteError::Storage)?;
            #[cfg(debug_assertions)]
            maybe_crash_in_transaction(&repo);
            guard.run(|| op(&repo))
        };
        // A conexão gravável já foi destruída acima; só então o lease sai.
        let _ = lease.release();

        match outcome {
            Ok(result) => result.map_err(WriteError::Storage),
            Err(err) => Err(WriteError::from_lease(err)),
        }
    }

    fn acquire(&self) -> Result<WriterLease, WriteError> {
        let deadline = Instant::now() + self.timeout;
        loop {
            match self.coordinator.acquire(WriterMode::Rust) {
                Ok(lease) => return Ok(lease),
                Err(LeaseError::Busy {
                    owner,
                    retry_after_ms,
                }) => {
                    if Instant::now() >= deadline {
                        tracing::warn!(
                            owner = ?owner,
                            retry_after_ms,
                            "lease de escrita de skills indisponível dentro do timeout"
                        );
                        return Err(WriteError::Busy { retry_after_ms });
                    }
                    std::thread::sleep(ACQUIRE_RETRY);
                }
                Err(err) => return Err(WriteError::from_lease(err)),
            }
        }
    }
}

/// Injeção de crash para o teste de migração controlada (porta G9).
///
/// Compilada SÓ em builds de debug e ativada por
/// `CALMON_TEST_CRASH_IN_TX=1`: abre uma transação `BEGIN IMMEDIATE`, grava
/// skill + snapshot parciais e aborta o processo sem COMMIT. O binário de
/// release não contém este caminho. A reabertura pelo WAL descarta a
/// transação inteira (rollback), provando que não sobra estado parcial.
#[cfg(debug_assertions)]
fn maybe_crash_in_transaction(repo: &SkillsRepository) {
    if std::env::var("CALMON_TEST_CRASH_IN_TX").as_deref() != Ok("1") {
        return;
    }
    let _ = repo.connection().execute_batch(
        "BEGIN IMMEDIATE;
         INSERT INTO skills (id, name, origin, domain, description, instructions, is_approved, updated_at)
           VALUES ('skill_crash_partial', 'Parcial', 'user', 'geral', '', '', 1, '2026-01-01T00:00:00.000Z')
           ON CONFLICT(id) DO NOTHING;
         INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
           VALUES ('skills_list', '[{\"id\":\"skill_crash_partial\"}]', '2026-01-01T00:00:00.000Z')
           ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json;",
    );
    eprintln!("[G9] CALMON_TEST_CRASH_IN_TX: abortando no meio da transação");
    std::process::abort();
}

#[cfg(test)]
mod tests {
    use super::{SkillsWriter, WriteError};
    use calmon_storage::{SkillsRepository, WriterCoordinator, WriterMode};
    use std::path::Path;
    use std::time::Duration;

    fn seeded_db(dir: &Path) -> std::path::PathBuf {
        let db = dir.join("brain.db");
        std::fs::write(&db, []).unwrap();
        let repo = SkillsRepository::writable(&db).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        db
    }

    #[test]
    fn escrita_roda_sob_lease_e_libera_depois() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let writer = SkillsWriter::new(
            &db,
            dir.path(),
            Duration::from_millis(500),
            Duration::from_secs(1),
        );
        let metadata_path = dir.path().join("writer.json");

        writer
            .with_lease(|repo| {
                let metadata: serde_json::Value =
                    serde_json::from_slice(&std::fs::read(&metadata_path).unwrap()).unwrap();
                assert_eq!(metadata["released"], false, "lease precisa estar ativo na escrita");
                assert_eq!(metadata["owner"]["mode"], "rust");
                repo.save_skills_snapshot_sync(&serde_json::json!([]), "2026-01-01T00:00:00.000Z")
            })
            .unwrap();

        let metadata: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&metadata_path).unwrap()).unwrap();
        assert_eq!(metadata["released"], true, "lease precisa ser liberado ao fim");
        assert!(metadata["owner"].is_null());
    }

    #[test]
    fn segunda_instancia_recusa_escrita_enquanto_lease_ocupado() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let first = WriterCoordinator::new(dir.path())
            .acquire(WriterMode::Rust)
            .unwrap();

        let writer = SkillsWriter::new(
            &db,
            dir.path(),
            Duration::from_millis(150),
            Duration::from_secs(10),
        );
        let executed = std::cell::Cell::new(false);
        let err = writer
            .with_lease(|_| {
                executed.set(true);
                Ok(())
            })
            .unwrap_err();

        assert!(matches!(err, WriteError::Busy { .. }), "veio {err:?}");
        assert!(!executed.get(), "a segunda instância não pode executar a escrita");

        first.release().unwrap();
        writer.with_lease(|_| Ok(())).unwrap();
    }
}
