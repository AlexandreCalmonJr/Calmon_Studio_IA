//! Pool GRAVÁVEL para testes de equivalência Node × Rust.
//!
//! Este módulo só é compilado com `cfg(test)` ou com a feature
//! `test-writable`, que o runtime do `calmon-api` nunca habilita. O pool
//! read-only de produção continua em [`crate::ReadOnlyDb`]; nenhum caminho
//! da API consegue abrir escrita.
//!
//! Uso permitido: cópias de banco em diretório temporário, criadas pelo
//! binário/example de equivalência e pelos testes. Nunca aponte para
//! `brain.db` real.

use std::path::{Path, PathBuf};
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::SqlitePool;

use crate::StorageError;

/// Banco de teste aberto para escrita (WAL, FK ligadas, `busy_timeout` 5 s).
///
/// Reproduz os PRAGMAs de conexão do escritor Node (ADR-008 §2.1) na cópia de
/// teste. O pool tem `max_connections = 1`, como o escritor único da fase.
#[derive(Debug, Clone)]
pub struct WritableDb {
    pool: SqlitePool,
    path: PathBuf,
}

impl WritableDb {
    /// Abre `path` (que já precisa existir e conter o schema real) para escrita.
    pub async fn connect_for_test(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let path = path.as_ref().to_path_buf();
        crate::path::ensure_database_file(&path)?;

        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(false)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_millis(5_000));

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;

        Ok(Self { pool, path })
    }

    /// Pool gravável (somente para testes/binário de equivalência).
    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// Caminho do banco aberto.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Fecha o pool (checkpoint do WAL acontece no último close).
    pub async fn close(self) {
        self.pool.close().await;
    }
}
