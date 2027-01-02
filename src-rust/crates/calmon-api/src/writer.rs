//! Escritor de domínios no runtime Axum (Fase 5, porta G9).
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
//! aquisição e destruída antes do `release`. No runtime Rust, os domínios
//! compartilham um único coordenador por diretório de dados; portanto as
//! escritas Rust ficam serializadas entre domínios. No modo legado, a flag fica
//! desligada e o Express permanece como escritor. WAL + `busy_timeout` ainda
//! protegem contra processos externos que abram o mesmo SQLite.
//!
//! A flag `CALMON_RUST_WRITES` (default desligada) é uma lista separada por
//! vírgula (`skills,notebooks,workflows`). Domínios desconhecidos são ignorados
//! com log; sem a flag, o Node é o único escritor e nenhuma rota de escrita
//! existe aqui.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use calmon_storage::{
    database_path_from_env, LeaseError, StorageError, WriterCoordinator, WriterLease, WriterMode,
};

use crate::error::ApiError;

/// Timeout curto para esperar o lease ficar livre (requisito da porta G9).
pub const DEFAULT_LEASE_TIMEOUT: Duration = Duration::from_secs(5);
/// Tempo até um lease sem heartbeat ser considerado abandonado.
pub const DEFAULT_STALE_AFTER: Duration = Duration::from_secs(10);
/// Intervalo entre tentativas de aquisição.
const ACQUIRE_RETRY: Duration = Duration::from_millis(25);

/// Domínios com escrita Rust suportada nesta fase.
pub const KNOWN_WRITE_DOMAINS: &[&str] = &[
    "skills",
    "notebooks",
    "workflows",
    "workspace",
    "knowledge",
    "packs",
    "maestro",
    "remote-control",
    "studios",
    "studio-extensions",
    "agents",
    "chat",
    "security",
    "auth",
    "voice",
    "assistant",
    "brain",
    "integrations",
    "models",
    "brand-kits",
    "presentations",
];

/// Lista validada de `CALMON_RUST_WRITES`.
///
/// Entradas vazias somem, maiúsculas viram minúsculas, repetidas são
/// deduplicadas e domínios desconhecidos são ignorados com `tracing::warn`.
pub fn rust_write_domains() -> Vec<String> {
    parse_write_domains(&std::env::var("CALMON_RUST_WRITES").unwrap_or_default())
}

/// Núcleo puro do parser (testável sem variável de ambiente global).
pub fn parse_write_domains(raw: &str) -> Vec<String> {
    let mut domains: Vec<String> = Vec::new();
    for entry in raw.split(',') {
        let domain = entry.trim().to_ascii_lowercase();
        if domain.is_empty() {
            continue;
        }
        if !KNOWN_WRITE_DOMAINS.contains(&domain.as_str()) {
            tracing::warn!(
                domain,
                known = ?KNOWN_WRITE_DOMAINS,
                "CALMON_RUST_WRITES: domínio desconhecido ignorado"
            );
            continue;
        }
        if !domains.contains(&domain) {
            domains.push(domain);
        }
    }
    domains
}

/// `CALMON_RUST_WRITES` contém `domain`? Default: desligado.
pub fn rust_writes_enabled(domain: &str) -> bool {
    rust_write_domains().iter().any(|entry| entry == domain)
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
    StaleEpoch {
        guard_epoch: u64,
        current_epoch: u64,
    },
    /// Outra falha do coordenador (I/O, metadado, lease quiescido).
    Lease(LeaseError),
    /// Falha do repositório/SQLite.
    Storage(StorageError),
}

/// Resultado de [`DomainWriter::with_lease_domain`]: falha do lease/escrita ou
/// erro de domínio devolvido pelo repositório.
#[derive(Debug)]
pub enum DomainWriteError<E> {
    Write(WriteError),
    Domain(E),
}

impl WriteError {
    fn from_lease(err: LeaseError) -> Self {
        match err {
            LeaseError::Busy { retry_after_ms, .. } => Self::Busy { retry_after_ms },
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
    pub fn into_api_error(self, domain: &str) -> ApiError {
        match self {
            Self::Busy { retry_after_ms } => ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "writer_busy",
                format!("Escritor de {domain} ocupado; tente novamente em {retry_after_ms} ms."),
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
                ApiError::internal(format!("Falha ao escrever no domínio {domain}: {err}"))
            }
        }
    }
}

/// Escritor de um domínio: lease + conexão gravável de vida curta.
///
/// Uma instância por domínio ligado; todas compartilham o MESMO
/// [`WriterCoordinator`] do diretório de dados (o epoch é um só).
#[derive(Debug)]
pub struct DomainWriter {
    domain: &'static str,
    db_path: PathBuf,
    coordinator: Arc<WriterCoordinator>,
    timeout: Duration,
}

impl DomainWriter {
    pub fn new(
        domain: &'static str,
        db_path: impl Into<PathBuf>,
        coordinator: Arc<WriterCoordinator>,
        timeout: Duration,
    ) -> Self {
        Self {
            domain,
            db_path: db_path.into(),
            coordinator,
            timeout,
        }
    }

    /// Coordenador compartilhado, configurado pelo ambiente:
    /// `CALMON_WRITER_LEASE_STALE_MS` (default 10000).
    pub fn coordinator_from_env() -> Arc<WriterCoordinator> {
        let db_path = database_path_from_env();
        let data_dir = db_path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        Arc::new(
            WriterCoordinator::new(data_dir).with_stale_after(env_duration(
                "CALMON_WRITER_LEASE_STALE_MS",
                DEFAULT_STALE_AFTER,
            )),
        )
    }

    /// Configura pelo ambiente quando `CALMON_RUST_WRITES` contém `domain`.
    ///
    /// `CALMON_WRITER_LEASE_TIMEOUT_MS` (default 5000) ajusta o timeout.
    pub fn from_env(domain: &'static str, coordinator: Arc<WriterCoordinator>) -> Option<Self> {
        if !rust_writes_enabled(domain) {
            return None;
        }
        Some(Self::new(
            domain,
            database_path_from_env(),
            coordinator,
            env_duration("CALMON_WRITER_LEASE_TIMEOUT_MS", DEFAULT_LEASE_TIMEOUT),
        ))
    }

    pub fn domain(&self) -> &'static str {
        self.domain
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Executa `op` com o lease adquirido; `op` abre a conexão gravável e a
    /// fecha antes de retornar (escopo), sempre antes do `release`.
    pub fn with_lease<T>(
        &self,
        op: impl FnOnce(&Path) -> Result<T, StorageError>,
    ) -> Result<T, WriteError> {
        match self.with_lease_domain(op) {
            Ok(value) => Ok(value),
            Err(DomainWriteError::Write(err)) => Err(err),
            Err(DomainWriteError::Domain(err)) => Err(WriteError::Storage(err)),
        }
    }

    /// Variante de [`Self::with_lease`] que preserva o erro de domínio do
    /// repositório (ex.: validação 400 ou estado ausente 503) em vez de
    /// esmagá-lo em [`WriteError::Storage`].
    pub fn with_lease_domain<T, E>(
        &self,
        op: impl FnOnce(&Path) -> Result<T, E>,
    ) -> Result<T, DomainWriteError<E>> {
        let lease = self.acquire().map_err(DomainWriteError::Write)?;
        let guard = lease.write_guard();
        if let Err(err) = guard.check() {
            let release = lease.release();
            if let Err(release_error) = release {
                return Err(DomainWriteError::Write(WriteError::from_lease(
                    release_error,
                )));
            }
            return Err(DomainWriteError::Write(WriteError::from_lease(err)));
        }

        let outcome = guard.run(|| op(&self.db_path));
        // A conexão gravável já foi destruída dentro de `op`; só então o lease sai.
        let release = lease.release();
        if let Err(err) = release {
            return Err(DomainWriteError::Write(WriteError::from_lease(err)));
        }

        match outcome {
            Ok(result) => result.map_err(DomainWriteError::Domain),
            Err(err) => Err(DomainWriteError::Write(WriteError::from_lease(err))),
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
                            domain = self.domain,
                            owner = ?owner,
                            retry_after_ms,
                            "lease de escrita indisponível dentro do timeout"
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

#[cfg(test)]
mod tests {
    use super::{DomainWriter, WriteError};
    use calmon_storage::{SkillsRepository, WriterCoordinator, WriterMode};
    use std::path::Path;
    use std::sync::Arc;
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
    fn flag_aceita_lista_deduplica_e_ignora_desconhecidos() {
        assert_eq!(
            super::parse_write_domains(" Skills , notebooks ,skills,bogus,,"),
            vec!["skills", "notebooks"]
        );
        assert!(super::parse_write_domains("").is_empty());
        assert!(super::parse_write_domains("  ,  ").is_empty());
        assert_eq!(super::parse_write_domains("notebooks"), vec!["notebooks"]);
    }

    /// `control-plane` não tem escrita migrada (as mutações são estado volátil
    /// do Node ou do executor): a flag é inerte, nunca um domínio escritor.
    #[test]
    fn control_plane_nao_e_dominio_escritor() {
        assert!(super::parse_write_domains("control-plane").is_empty());
        assert!(super::parse_write_domains("skills,control-plane")
            .iter()
            .all(|domain| domain != "control-plane"));
    }

    fn writer(db: &Path, dir: &Path, timeout_ms: u64) -> DomainWriter {
        DomainWriter::new(
            "skills",
            db,
            Arc::new(WriterCoordinator::new(dir)),
            Duration::from_millis(timeout_ms),
        )
    }

    #[test]
    fn escrita_roda_sob_lease_e_libera_depois() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let writer = writer(&db, dir.path(), 500);
        let metadata_path = dir.path().join("writer.json");

        writer
            .with_lease(|db_path| {
                let metadata: serde_json::Value =
                    serde_json::from_slice(&std::fs::read(&metadata_path).unwrap()).unwrap();
                assert_eq!(
                    metadata["released"], false,
                    "lease precisa estar ativo na escrita"
                );
                assert_eq!(metadata["owner"]["mode"], "rust");
                let repo = SkillsRepository::writable(db_path)?;
                repo.save_skills_snapshot_sync(&serde_json::json!([]), "2026-01-01T00:00:00.000Z")
            })
            .unwrap();

        let metadata: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&metadata_path).unwrap()).unwrap();
        assert_eq!(
            metadata["released"], true,
            "lease precisa ser liberado ao fim"
        );
        assert!(metadata["owner"].is_null());
    }

    #[test]
    fn segunda_instancia_recusa_escrita_enquanto_lease_ocupado() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let first = WriterCoordinator::new(dir.path())
            .acquire(WriterMode::Rust)
            .unwrap();

        let writer = writer(&db, dir.path(), 150);
        let executed = std::cell::Cell::new(false);
        let err = writer
            .with_lease(|_| {
                executed.set(true);
                Ok(())
            })
            .unwrap_err();

        assert!(matches!(err, WriteError::Busy { .. }), "veio {err:?}");
        assert!(
            !executed.get(),
            "a segunda instância não pode executar a escrita"
        );

        first.release().unwrap();
        writer.with_lease(|_| Ok(())).unwrap();
    }
}
