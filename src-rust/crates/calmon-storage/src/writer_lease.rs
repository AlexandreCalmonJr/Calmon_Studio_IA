//! Coordenador de propriedade de escrita do SQLite (Fase 5, porta G5).
//!
//! Implementa o protocolo do ADR-008: lease por processo, `epoch` monotônico,
//! handoff explícito e guarda que recusa escrita com epoch antigo. **Nenhuma
//! conexão de banco é aberta aqui**: o coordenador só manipula arquivos de
//! controle no diretório de dados; o escritor real (Node hoje) continua sendo
//! quem executa o SQL.
//!
//! # Mecanismo escolhido
//!
//! - **Exclusão mútua cross-process:** lock de arquivo do SO em
//!   `writer.lock` via [`std::fs::File::try_lock`] (advisory lock; no Windows
//!   é `LockFileEx`, no Unix `flock`). O SO libera o lock quando o processo
//!   morre, então não existe lease "fantasma" após crash.
//! - **Estado do lease:** `writer.json`, escrito de forma atômica
//!   (arquivo temporário + rename), com `epoch`, dono (`pid`, modo,
//!   heartbeat) e a dica de próximo escritor.
//! - **Auditoria:** `writer-audit.jsonl`, uma linha JSON por aquisição,
//!   release e handoff (epoch, pid, modo, timestamp).
//!
//! Por que não uma tabela de metadados no SQLite? O coordenador precisa
//! funcionar *antes* de qualquer escritor abrir o banco (inclusive quando o
//! banco está corrompido ou em quarentena) e não pode depender de uma conexão
//! gravável, que o runtime read-only do `calmon-api` não tem. O lock de arquivo
//! do SO também é a única forma de exclusão que o próprio SO libera em crash.
//! O metadado fica em arquivo separado (não no `writer.lock`) porque no Windows
//! locks de arquivo são mandatórios: um leitor não conseguiria ler o JSON
//! enquanto o dono mantém o lock.
//!
//! # Protocolo de handoff
//!
//! 1. O dono atual chama [`WriterLease::handoff`].
//! 2. `quiesce`: o dono para de aceitar escritas; toda [`WriteGuard`] do lease
//!    passa a recusar (flag compartilhada).
//! 3. `checkpoint`: o chamador executa o checkpoint WAL real
//!    (`PRAGMA wal_checkpoint(PASSIVE)`) pela conexão do escritor atual.
//! 4. O coordenador incrementa `epoch` e publica `writer.json`
//!    (`released: true`, `next_mode`), depois solta o lock.
//! 5. O novo escritor adquire (`acquire`), recebe um epoch novo (sempre maior)
//!    e só então abre a escrita.
//! 6. Qualquer guarda com epoch antigo falha com [`LeaseError::StaleEpoch`].

use std::cell::Cell;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Nome do arquivo de lock (exclusão mútua do SO).
pub const LOCK_FILE_NAME: &str = "writer.lock";
/// Nome do arquivo de metadados do lease.
pub const METADATA_FILE_NAME: &str = "writer.json";
/// Nome do log de auditoria (JSONL).
pub const AUDIT_FILE_NAME: &str = "writer-audit.jsonl";
/// Versão do formato de `writer.json`.
pub const METADATA_SCHEMA: u32 = 1;
/// Tempo padrão até um lease sem heartbeat ser considerado expirado.
pub const DEFAULT_STALE_AFTER: Duration = Duration::from_secs(10);

/// Quem pode ser dono da escrita.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WriterMode {
    /// Escritor legado (`node:sqlite`).
    Node,
    /// Escritor Rust (SQLx), só em teste/binário até a migração controlada.
    Rust,
}

/// Dados do dono do lease.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeaseOwnerInfo {
    pub mode: WriterMode,
    pub pid: u32,
    pub started_at_ms: u64,
    pub heartbeat_at_ms: u64,
}

/// Conteúdo de `writer.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeaseMetadata {
    /// Versão do formato.
    pub schema: u32,
    /// Epoch monotônico; nunca regride e nunca é reutilizado.
    pub epoch: u64,
    /// Dono atual (ausente após release/handoff).
    pub owner: Option<LeaseOwnerInfo>,
    /// `true` quando liberado de forma limpa (release ou handoff).
    pub released: bool,
    /// Dica do handoff: quem deve assumir em seguida.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_mode: Option<WriterMode>,
    /// Timestamp da última atualização do arquivo.
    pub updated_at_ms: u64,
}

impl LeaseMetadata {
    fn empty() -> Self {
        Self {
            schema: METADATA_SCHEMA,
            epoch: 0,
            owner: None,
            released: true,
            next_mode: None,
            updated_at_ms: 0,
        }
    }
}

/// Relatório de um handoff concluído.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffReport {
    /// Epoch do escritor que se retirou.
    pub from_epoch: u64,
    /// Epoch publicado pelo coordenador (o próximo `acquire` incrementa de novo).
    pub to_epoch: u64,
    /// Escritor indicado para assumir.
    pub next_mode: WriterMode,
    pub completed_at_ms: u64,
}

/// Erros do coordenador de escrita.
#[derive(Debug, Error)]
pub enum LeaseError {
    /// Outro dono detém o lease (lock do SO ocupado ou heartbeat ainda fresco).
    #[error("lease de escrita ocupado (dono: {owner:?}); tente novamente em {retry_after_ms} ms")]
    Busy {
        owner: Option<LeaseOwnerInfo>,
        retry_after_ms: u64,
    },

    /// O chamador está com um epoch que não é mais o atual.
    #[error("epoch antigo: a guarda tem {guard_epoch}, o lease atual é {current_epoch}")]
    StaleEpoch {
        guard_epoch: u64,
        current_epoch: u64,
    },

    /// O lease do chamador já foi quiescido/liberado.
    #[error("escritor quiescido: o lease foi encerrado e não aceita mais escrita")]
    Quiesced,

    /// O handoff terminou sem executar uma das etapas obrigatórias.
    #[error("handoff incompleto: etapa {step} não executada")]
    HandoffIncomplete { step: &'static str },

    /// Falha de I/O nos arquivos de controle.
    #[error("I/O no arquivo de lease {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    /// `writer.json` ilegível (JSON inválido).
    #[error("metadado de lease inválido em {path}: {source}")]
    Metadata {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },

    /// O checkpoint WAL fornecido ao handoff falhou.
    #[error("checkpoint WAL falhou durante o handoff: {0}")]
    Checkpoint(String),
}

/// Coordenador de propriedade de escrita para um diretório de dados.
#[derive(Debug, Clone)]
pub struct WriterCoordinator {
    data_dir: PathBuf,
    stale_after: Duration,
}

impl WriterCoordinator {
    /// Cria o coordenador para `<data_dir>/writer.{lock,json}`.
    pub fn new(data_dir: impl AsRef<Path>) -> Self {
        Self {
            data_dir: data_dir.as_ref().to_path_buf(),
            stale_after: DEFAULT_STALE_AFTER,
        }
    }

    /// Ajusta o timeout de lease expirado (crash do dono).
    pub fn with_stale_after(mut self, stale_after: Duration) -> Self {
        self.stale_after = stale_after;
        self
    }

    /// Diretório dos arquivos de controle.
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn lock_path(&self) -> PathBuf {
        self.data_dir.join(LOCK_FILE_NAME)
    }

    pub fn metadata_path(&self) -> PathBuf {
        self.data_dir.join(METADATA_FILE_NAME)
    }

    pub fn audit_path(&self) -> PathBuf {
        self.data_dir.join(AUDIT_FILE_NAME)
    }

    /// Epoch atual (0 quando nunca houve lease).
    pub fn current_epoch(&self) -> Result<u64, LeaseError> {
        Ok(self
            .read_metadata()?
            .map(|metadata| metadata.epoch)
            .unwrap_or(0))
    }

    /// Metadados atuais, se existirem.
    pub fn current_metadata(&self) -> Result<Option<LeaseMetadata>, LeaseError> {
        self.read_metadata()
    }

    /// Adquire o lease para `mode`.
    ///
    /// Só um processo consegue o lock do SO por vez. Se o lock estiver livre
    /// mas o heartbeat do dono anterior ainda for recente (crash há menos de
    /// `stale_after`), a aquisição é recusada até o timeout expirar.
    pub fn acquire(&self, mode: WriterMode) -> Result<WriterLease, LeaseError> {
        std::fs::create_dir_all(&self.data_dir)
            .map_err(|source| self.io_error(&self.data_dir, source))?;

        let lock_path = self.lock_path();
        let lock_file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(&lock_path)
            .map_err(|source| self.io_error(&lock_path, source))?;

        if let Err(err) = lock_file.try_lock() {
            if is_lock_busy(&err) {
                let metadata = self.read_metadata()?;
                return Err(self.busy_error(metadata.as_ref(), 0));
            }
            return Err(self.io_error(&lock_path, err.into()));
        }

        let now = now_ms();
        let metadata = self.read_metadata()?;
        if let Some(metadata) = metadata.as_ref() {
            if let Some(deadline) = self.active_owner_deadline(metadata) {
                if now < deadline {
                    // Dono morreu (lock livre) mas o heartbeat ainda é fresco:
                    // não assume antes do timeout para não sobrepor escritas.
                    drop(lock_file);
                    return Err(self.busy_error(Some(metadata), deadline - now));
                }
            }
        }

        let epoch = metadata
            .as_ref()
            .map(|metadata| metadata.epoch)
            .unwrap_or(0)
            .saturating_add(1);
        let owner = LeaseOwnerInfo {
            mode,
            pid: std::process::id(),
            started_at_ms: now,
            heartbeat_at_ms: now,
        };
        let next = LeaseMetadata {
            schema: METADATA_SCHEMA,
            epoch,
            owner: Some(owner),
            released: false,
            next_mode: None,
            updated_at_ms: now,
        };
        self.write_metadata(&next)?;
        self.append_audit("acquire", &next);

        Ok(WriterLease {
            coordinator: self.clone(),
            lock_file: Some(lock_file),
            epoch,
            mode,
            quiesced: Arc::new(AtomicBool::new(false)),
        })
    }

    fn io_error(&self, path: &Path, source: std::io::Error) -> LeaseError {
        LeaseError::Io {
            path: path.to_path_buf(),
            source,
        }
    }

    fn busy_error(&self, metadata: Option<&LeaseMetadata>, floor_ms: u64) -> LeaseError {
        let now = now_ms();
        let retry_after_ms = metadata
            .and_then(|metadata| self.active_owner_deadline(metadata))
            .map(|deadline| deadline.saturating_sub(now))
            .unwrap_or(0)
            .max(floor_ms);
        LeaseError::Busy {
            owner: metadata.and_then(|metadata| metadata.owner.clone()),
            retry_after_ms,
        }
    }

    /// Deadline de expiração do dono atual, se houver um lease ativo.
    fn active_owner_deadline(&self, metadata: &LeaseMetadata) -> Option<u64> {
        if metadata.released {
            return None;
        }
        let owner = metadata.owner.as_ref()?;
        Some(
            owner
                .heartbeat_at_ms
                .saturating_add(self.stale_after.as_millis() as u64),
        )
    }

    fn read_metadata(&self) -> Result<Option<LeaseMetadata>, LeaseError> {
        let path = self.metadata_path();
        match std::fs::read(&path) {
            Ok(bytes) if bytes.is_empty() => Ok(None),
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|source| LeaseError::Metadata { path, source }),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
            Err(source) => Err(self.io_error(&path, source)),
        }
    }

    fn write_metadata(&self, metadata: &LeaseMetadata) -> Result<(), LeaseError> {
        let path = self.metadata_path();
        let tmp = self
            .data_dir
            .join(format!("{METADATA_FILE_NAME}.tmp.{}", std::process::id()));
        let json = serde_json::to_vec_pretty(metadata).map_err(|source| LeaseError::Metadata {
            path: path.clone(),
            source,
        })?;
        std::fs::write(&tmp, json).map_err(|source| self.io_error(&tmp, source))?;
        // Rename atômico: leitores veem o JSON antigo ou o novo, nunca metade.
        std::fs::rename(&tmp, &path).map_err(|source| self.io_error(&path, source))
    }

    /// Auditoria é evidência, não fonte de verdade: falha de log não derruba o lease.
    fn append_audit(&self, action: &str, metadata: &LeaseMetadata) {
        let path = self.audit_path();
        let line = serde_json::json!({
            "action": action,
            "epoch": metadata.epoch,
            "mode": metadata.owner.as_ref().map(|owner| owner.mode),
            "pid": metadata.owner.as_ref().map(|owner| owner.pid),
            "released": metadata.released,
            "next_mode": metadata.next_mode,
            "at_ms": metadata.updated_at_ms,
        })
        .to_string();
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{line}");
        }
    }
}

/// Lease ativo de escrita. Soltar sem `release`/`handoff` equivale a crash:
/// o lock do SO cai junto e o próximo dono espera o timeout do heartbeat.
#[derive(Debug)]
pub struct WriterLease {
    coordinator: WriterCoordinator,
    lock_file: Option<File>,
    epoch: u64,
    mode: WriterMode,
    quiesced: Arc<AtomicBool>,
}

impl WriterLease {
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn mode(&self) -> WriterMode {
        self.mode
    }

    /// Cria a guarda de escrita vinculada a este epoch.
    pub fn write_guard(&self) -> WriteGuard {
        WriteGuard {
            epoch: self.epoch,
            quiesced: Arc::clone(&self.quiesced),
            metadata_path: self.coordinator.metadata_path(),
        }
    }

    /// Atualiza o heartbeat do dono (leases longos precisam chamar isto).
    pub fn heartbeat(&self) -> Result<u64, LeaseError> {
        if self.quiesced.load(Ordering::SeqCst) {
            return Err(LeaseError::Quiesced);
        }
        let mut metadata =
            self.coordinator
                .read_metadata()?
                .ok_or_else(|| LeaseError::StaleEpoch {
                    guard_epoch: self.epoch,
                    current_epoch: 0,
                })?;
        if metadata.epoch != self.epoch {
            return Err(LeaseError::StaleEpoch {
                guard_epoch: self.epoch,
                current_epoch: metadata.epoch,
            });
        }
        let now = now_ms();
        if let Some(owner) = metadata.owner.as_mut() {
            owner.heartbeat_at_ms = now;
        }
        metadata.updated_at_ms = now;
        self.coordinator.write_metadata(&metadata)?;
        Ok(now)
    }

    /// Libera o lease de forma limpa (epoch permanece; próximo `acquire` incrementa).
    pub fn release(mut self) -> Result<(), LeaseError> {
        self.quiesced.store(true, Ordering::SeqCst);
        if let Some(mut metadata) = self.coordinator.read_metadata()? {
            if metadata.epoch == self.epoch {
                metadata.owner = None;
                metadata.released = true;
                metadata.updated_at_ms = now_ms();
                self.coordinator.write_metadata(&metadata)?;
                self.coordinator.append_audit("release", &metadata);
            }
        }
        self.unlock();
        Ok(())
    }

    /// Executa o handoff completo: quiesce → checkpoint WAL → epoch++ → libera.
    ///
    /// O corpo recebe dois callbacks:
    /// - `quiesce`: marca o lease como quiescido; as guardas passam a recusar;
    /// - `checkpoint(action)`: executa o checkpoint WAL real fornecido pelo
    ///   chamador (ex.: `PRAGMA wal_checkpoint(PASSIVE)`) e registra a evidência.
    ///
    /// O epoch só é incrementado se o corpo executar as duas etapas.
    pub fn handoff<F>(mut self, next: WriterMode, body: F) -> Result<HandoffReport, LeaseError>
    where
        F: FnOnce(&QuiesceFn<'_>, &CheckpointFn<'_>) -> Result<(), LeaseError>,
    {
        let quiesced = Cell::new(false);
        let checkpointed = Cell::new(false);
        let quiesced_flag = Arc::clone(&self.quiesced);
        {
            let quiesce = || {
                quiesced_flag.store(true, Ordering::SeqCst);
                quiesced.set(true);
            };
            let checkpoint = |action: &mut dyn FnMut() -> Result<(), LeaseError>| {
                action()?;
                checkpointed.set(true);
                Ok(())
            };
            body(&quiesce, &checkpoint)?;
        }

        if !quiesced.get() {
            return Err(LeaseError::HandoffIncomplete { step: "quiesce" });
        }
        if !checkpointed.get() {
            return Err(LeaseError::HandoffIncomplete { step: "checkpoint" });
        }

        let from_epoch = self.epoch;
        let metadata = self
            .coordinator
            .read_metadata()?
            .unwrap_or_else(LeaseMetadata::empty);
        if metadata.epoch != from_epoch {
            return Err(LeaseError::StaleEpoch {
                guard_epoch: from_epoch,
                current_epoch: metadata.epoch,
            });
        }

        let completed_at_ms = now_ms();
        let to_epoch = from_epoch.saturating_add(1);
        let next_metadata = LeaseMetadata {
            schema: METADATA_SCHEMA,
            epoch: to_epoch,
            owner: None,
            released: true,
            next_mode: Some(next),
            updated_at_ms: completed_at_ms,
        };
        self.coordinator.write_metadata(&next_metadata)?;
        self.coordinator.append_audit("handoff", &next_metadata);
        self.unlock();

        Ok(HandoffReport {
            from_epoch,
            to_epoch,
            next_mode: next,
            completed_at_ms,
        })
    }

    fn unlock(&mut self) {
        if let Some(file) = self.lock_file.take() {
            let _ = file.unlock();
        }
    }
}

impl Drop for WriterLease {
    fn drop(&mut self) {
        self.quiesced.store(true, Ordering::SeqCst);
        self.unlock();
    }
}

/// Callback de quiesce fornecido ao handoff.
pub type QuiesceFn<'a> = dyn Fn() + 'a;
/// Callback de checkpoint fornecido ao handoff: executa a ação WAL do chamador.
pub type CheckpointFn<'a> =
    dyn Fn(&mut dyn FnMut() -> Result<(), LeaseError>) -> Result<(), LeaseError> + 'a;

/// Guarda que recusa escrita quando o epoch do chamador não é mais o atual.
#[derive(Debug, Clone)]
pub struct WriteGuard {
    epoch: u64,
    quiesced: Arc<AtomicBool>,
    metadata_path: PathBuf,
}

impl WriteGuard {
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    /// Verifica se este epoch ainda pode escrever.
    ///
    /// Recusa quando o lease foi quiescido/liberado ([`LeaseError::Quiesced`])
    /// ou quando outro escritor já publicou um epoch maior
    /// ([`LeaseError::StaleEpoch`]).
    pub fn check(&self) -> Result<(), LeaseError> {
        let current = read_epoch(&self.metadata_path)?;
        if current != self.epoch {
            return Err(LeaseError::StaleEpoch {
                guard_epoch: self.epoch,
                current_epoch: current,
            });
        }
        if self.quiesced.load(Ordering::SeqCst) {
            return Err(LeaseError::Quiesced);
        }
        Ok(())
    }

    /// Executa `op` somente se o epoch ainda for válido.
    pub fn run<T>(&self, op: impl FnOnce() -> T) -> Result<T, LeaseError> {
        self.check()?;
        Ok(op())
    }
}

fn read_epoch(path: &Path) -> Result<u64, LeaseError> {
    match std::fs::read(path) {
        Ok(bytes) if bytes.is_empty() => Ok(0),
        Ok(bytes) => serde_json::from_slice::<LeaseMetadata>(&bytes)
            .map(|metadata| metadata.epoch)
            .map_err(|source| LeaseError::Metadata {
                path: path.to_path_buf(),
                source,
            }),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(0),
        Err(source) => Err(LeaseError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

fn is_lock_busy(err: &std::fs::TryLockError) -> bool {
    match err {
        std::fs::TryLockError::WouldBlock => true,
        // Windows: ERROR_LOCK_VIOLATION (33); Unix: EWOULDBLOCK/EAGAIN.
        std::fs::TryLockError::Error(err) => {
            err.kind() == ErrorKind::WouldBlock
                || matches!(err.raw_os_error(), Some(33) | Some(11) | Some(35))
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::{
        HandoffReport, LeaseError, WriterCoordinator, WriterMode, AUDIT_FILE_NAME,
        METADATA_FILE_NAME,
    };
    use std::path::PathBuf;
    use std::sync::{Arc, Barrier};
    use std::time::{Duration, Instant};

    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
    use sqlx::{Row, SqlitePool};

    fn coordinator(dir: &std::path::Path) -> WriterCoordinator {
        WriterCoordinator::new(dir)
    }

    #[test]
    fn dois_coordenadores_concorrentes_so_um_adquire() {
        let dir = tempfile::tempdir().unwrap();
        let barrier = Arc::new(Barrier::new(3));
        let mut handles = Vec::new();

        for _ in 0..2 {
            let path = dir.path().to_path_buf();
            let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                let coordinator = WriterCoordinator::new(path);
                barrier.wait();
                coordinator.acquire(WriterMode::Rust).and_then(|lease| {
                    let epoch = lease.epoch();
                    lease.release()?;
                    Ok(epoch)
                })
            }));
        }

        barrier.wait();
        let results: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();

        let epochs: Vec<u64> = results
            .iter()
            .filter_map(|result| result.as_ref().ok().copied())
            .collect();
        let busy = results
            .iter()
            .filter(|result| matches!(result, Err(LeaseError::Busy { .. })))
            .count();

        assert_eq!(
            epochs.len(),
            1,
            "exatamente um escritor deve vencer: {results:?}"
        );
        assert_eq!(busy, 1, "o perdedor deve receber Busy: {results:?}");

        // O vencedor soltou o lease ao sair da thread; o próximo adquire epoch maior.
        let lease = coordinator(dir.path()).acquire(WriterMode::Node).unwrap();
        assert!(lease.epoch() > epochs[0]);
        lease.release().unwrap();
    }

    #[test]
    fn epoch_e_monotonico_entre_aquisicoes_e_handoff() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());

        let first = coordinator.acquire(WriterMode::Rust).unwrap();
        let first_epoch = first.epoch();
        first.release().unwrap();

        let second = coordinator.acquire(WriterMode::Node).unwrap();
        assert!(second.epoch() > first_epoch);
        let second_epoch = second.epoch();

        let report = second
            .handoff(WriterMode::Rust, |quiesce, checkpoint| {
                quiesce();
                checkpoint(&mut || Ok(()))?;
                Ok(())
            })
            .unwrap();
        assert_eq!(report.from_epoch, second_epoch);
        assert_eq!(report.to_epoch, second_epoch + 1);
        assert_eq!(coordinator.current_epoch().unwrap(), second_epoch + 1);

        let third = coordinator.acquire(WriterMode::Rust).unwrap();
        assert!(third.epoch() > report.to_epoch);
        third.release().unwrap();
    }

    #[test]
    fn guarda_recusa_epoch_antigo_apos_novo_dono() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());

        let lease = coordinator.acquire(WriterMode::Rust).unwrap();
        let guard = lease.write_guard();
        let old_epoch = lease.epoch();
        lease.release().unwrap();

        let new_lease = coordinator.acquire(WriterMode::Node).unwrap();
        let current = new_lease.epoch();
        assert!(current > old_epoch);

        let executed = std::cell::Cell::new(false);
        let result = guard.run(|| executed.set(true));
        assert!(matches!(
            result,
            Err(LeaseError::StaleEpoch {
                guard_epoch,
                current_epoch
            }) if guard_epoch == old_epoch && current_epoch == current
        ));
        assert!(
            !executed.get(),
            "escrita com epoch antigo não pode executar"
        );

        new_lease.write_guard().check().unwrap();
        new_lease.release().unwrap();
    }

    #[test]
    fn guarda_recusa_apos_release_mesmo_sem_novo_dono() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());

        let lease = coordinator.acquire(WriterMode::Rust).unwrap();
        let guard = lease.write_guard();
        lease.release().unwrap();

        // Epoch não mudou, mas o lease foi quiescido.
        assert!(matches!(guard.check(), Err(LeaseError::Quiesced)));
    }

    #[test]
    fn handoff_completo_quiesce_checkpoint_e_novo_escritor() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());

        let lease = coordinator.acquire(WriterMode::Rust).unwrap();
        let first_epoch = lease.epoch();
        let guard = lease.write_guard();
        let checkpoints = std::cell::Cell::new(0);

        let report = lease
            .handoff(WriterMode::Node, |quiesce, checkpoint| {
                quiesce();
                assert!(
                    matches!(guard.check(), Err(LeaseError::Quiesced)),
                    "após quiesce a guarda precisa recusar antes do epoch++"
                );
                checkpoint(&mut || {
                    checkpoints.set(checkpoints.get() + 1);
                    Ok(())
                })?;
                Ok(())
            })
            .unwrap();

        assert_eq!(report.from_epoch, first_epoch);
        assert_eq!(report.to_epoch, first_epoch + 1);
        assert_eq!(report.next_mode, WriterMode::Node);
        assert_eq!(checkpoints.get(), 1);

        let metadata = coordinator.current_metadata().unwrap().unwrap();
        assert!(metadata.released);
        assert!(metadata.owner.is_none());
        assert_eq!(metadata.next_mode, Some(WriterMode::Node));

        // Guarda antiga vê o epoch publicado pelo handoff.
        assert!(matches!(
            guard.check(),
            Err(LeaseError::StaleEpoch {
                guard_epoch,
                current_epoch
            }) if guard_epoch == first_epoch && current_epoch == first_epoch + 1
        ));

        let next = coordinator.acquire(WriterMode::Node).unwrap();
        assert_eq!(next.epoch(), first_epoch + 2);
        next.write_guard().check().unwrap();
        next.release().unwrap();

        let audit = std::fs::read_to_string(coordinator.audit_path()).unwrap();
        assert!(audit.contains("\"action\":\"handoff\""));
        assert!(audit.contains("\"action\":\"acquire\""));
    }

    #[test]
    fn handoff_sem_quiesce_falha_sem_incrementar_epoch() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());
        let lease = coordinator.acquire(WriterMode::Rust).unwrap();
        let epoch = lease.epoch();

        let err = lease
            .handoff(WriterMode::Node, |_quiesce, _checkpoint| Ok(()))
            .unwrap_err();
        assert!(matches!(
            err,
            LeaseError::HandoffIncomplete { step: "quiesce" }
        ));
        assert_eq!(coordinator.current_epoch().unwrap(), epoch);
    }

    #[test]
    fn handoff_sem_checkpoint_falha_sem_incrementar_epoch() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());
        let lease = coordinator.acquire(WriterMode::Rust).unwrap();
        let epoch = lease.epoch();

        let err = lease
            .handoff(WriterMode::Node, |quiesce, _checkpoint| {
                quiesce();
                Ok(())
            })
            .unwrap_err();
        assert!(matches!(
            err,
            LeaseError::HandoffIncomplete { step: "checkpoint" }
        ));
        assert_eq!(coordinator.current_epoch().unwrap(), epoch);
    }

    #[test]
    fn metadado_corrompido_retorna_erro_claro() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());
        std::fs::write(coordinator.metadata_path(), b"{ nao e json").unwrap();

        let err = coordinator.acquire(WriterMode::Rust).unwrap_err();
        assert!(matches!(err, LeaseError::Metadata { .. }));

        std::fs::remove_file(coordinator.metadata_path()).unwrap();
        coordinator
            .acquire(WriterMode::Rust)
            .unwrap()
            .release()
            .unwrap();
    }

    // ---------- crash do dono: processo filho morto sem release ----------

    const CHILD_DIR_ENV: &str = "CALMON_WRITER_LEASE_CHILD_DIR";
    const CRASH_TEST: &str = "writer_lease::tests::crash_do_dono_permite_reaquisicao_apos_timeout";

    struct ChildGuard(std::process::Child);

    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn crash_do_dono_permite_reaquisicao_apos_timeout() {
        // Modo filho: adquire o lease e fica vivo até o pai matar o processo.
        if let Some(dir) = std::env::var_os(CHILD_DIR_ENV) {
            let coordinator = WriterCoordinator::new(PathBuf::from(dir));
            let lease = coordinator.acquire(WriterMode::Rust).unwrap();
            println!("CHILD_EPOCH={}", lease.epoch());
            loop {
                std::thread::sleep(Duration::from_secs(1));
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let stale_after = Duration::from_secs(1);
        let coordinator = coordinator(dir.path()).with_stale_after(stale_after);

        let mut child = ChildGuard(
            std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", CRASH_TEST, "--nocapture"])
                .env(CHILD_DIR_ENV, dir.path())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap(),
        );
        let child_pid = child.0.id();

        let deadline = Instant::now() + Duration::from_secs(20);
        let child_epoch = loop {
            if let Some(metadata) = coordinator.current_metadata().unwrap() {
                if metadata.owner.as_ref().map(|owner| owner.pid) == Some(child_pid) {
                    break metadata.epoch;
                }
            }
            assert!(
                Instant::now() < deadline,
                "filho não adquiriu o lease a tempo"
            );
            std::thread::sleep(Duration::from_millis(20));
        };

        // Crash: processo encerrado sem release; o SO solta o lock.
        child.0.kill().unwrap();
        child.0.wait().unwrap();

        // Heartbeat fresco: ainda não pode assumir.
        match coordinator.acquire(WriterMode::Node) {
            Err(LeaseError::Busy { .. }) => {}
            other => panic!("esperava Busy logo após o crash, veio {other:?}"),
        }

        std::thread::sleep(stale_after + Duration::from_millis(300));
        let lease = coordinator
            .acquire(WriterMode::Node)
            .expect("reaquisição após o timeout do heartbeat");
        assert!(lease.epoch() > child_epoch);
        lease.release().unwrap();
    }

    // ---------- handoff com checkpoint WAL real e integridade ----------

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Runtime::new().unwrap()
    }

    fn open_database(runtime: &tokio::runtime::Runtime, path: &std::path::Path) -> SqlitePool {
        runtime.block_on(async {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(path)
                        .create_if_missing(true)
                        .journal_mode(SqliteJournalMode::Wal),
                )
                .await
                .unwrap();
            sqlx::query(
                "CREATE TABLE escritas (id INTEGER PRIMARY KEY, epoch INTEGER NOT NULL, \
                 origem TEXT NOT NULL)",
            )
            .execute(&pool)
            .await
            .unwrap();
            pool
        })
    }

    #[test]
    fn estresse_50_handoffs_mantem_integridade() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("brain.db");
        let runtime = runtime();
        let pool = open_database(&runtime, &db_path);
        let coordinator = coordinator(dir.path());

        let mut last_epoch = 0u64;
        const CYCLES: usize = 50;

        for cycle in 0..CYCLES {
            let mode = if cycle % 2 == 0 {
                WriterMode::Rust
            } else {
                WriterMode::Node
            };
            let next = if cycle % 2 == 0 {
                WriterMode::Node
            } else {
                WriterMode::Rust
            };

            let lease = coordinator.acquire(mode).unwrap();
            let epoch = lease.epoch();
            assert!(epoch > last_epoch, "epoch deve crescer a cada ciclo");

            let guard = lease.write_guard();
            guard
                .run(|| {
                    runtime.block_on(async {
                        sqlx::query("INSERT INTO escritas (epoch, origem) VALUES (?, ?)")
                            .bind(epoch as i64)
                            .bind(format!("{mode:?}"))
                            .execute(&pool)
                            .await
                            .unwrap();
                    });
                })
                .unwrap();

            let started = Instant::now();
            let report: HandoffReport = lease
                .handoff(next, |quiesce, checkpoint| {
                    quiesce();
                    assert!(guard.check().is_err(), "guarda viva durante o handoff");
                    checkpoint(&mut || {
                        let busy: i64 = runtime.block_on(async {
                            let row = sqlx::query("PRAGMA wal_checkpoint(PASSIVE)")
                                .fetch_one(&pool)
                                .await
                                .unwrap();
                            row.get::<i64, _>("busy")
                        });
                        assert_eq!(busy, 0, "WAL ocupado durante o checkpoint do handoff");
                        Ok(())
                    })?;
                    Ok(())
                })
                .unwrap();
            assert!(
                started.elapsed() < Duration::from_secs(1),
                "handoff excedeu 1 s (porta G5)"
            );
            last_epoch = report.to_epoch;

            let integrity: String = runtime.block_on(async {
                sqlx::query_scalar("PRAGMA quick_check(1)")
                    .fetch_one(&pool)
                    .await
                    .unwrap()
            });
            assert_eq!(integrity, "ok", "quick_check falhou no ciclo {cycle}");

            let rows: i64 = runtime.block_on(async {
                sqlx::query_scalar("SELECT COUNT(*) FROM escritas")
                    .fetch_one(&pool)
                    .await
                    .unwrap()
            });
            assert_eq!(rows, (cycle + 1) as i64);
        }

        let distinct: i64 = runtime.block_on(async {
            sqlx::query_scalar("SELECT COUNT(DISTINCT epoch) FROM escritas")
                .fetch_one(&pool)
                .await
                .unwrap()
        });
        assert_eq!(
            distinct, CYCLES as i64,
            "nenhuma escrita duplicada por epoch"
        );

        runtime.block_on(pool.close());
    }

    #[test]
    fn arquivos_de_controle_sao_criados_no_diretorio_de_dados() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = coordinator(dir.path());
        let lease = coordinator.acquire(WriterMode::Rust).unwrap();
        assert!(coordinator.lock_path().exists());
        assert!(coordinator.metadata_path().exists());
        lease.release().unwrap();
        assert!(coordinator.audit_path().exists());
        assert_eq!(
            coordinator.metadata_path().file_name().unwrap(),
            METADATA_FILE_NAME
        );
        assert_eq!(
            coordinator.audit_path().file_name().unwrap(),
            AUDIT_FILE_NAME
        );
    }
}
