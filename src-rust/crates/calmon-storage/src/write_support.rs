//! Suporte compartilhado às escritas dos domínios (Fase 5).
//!
//! A abertura gravável só existe em teste/equivalência (`test-writable`) ou no
//! runtime sob lease (`writer`, habilitado pelo `calmon-api`). O runtime padrão
//! do `calmon-storage` continua READ-ONLY ([`crate::ReadOnlyDb`]).
//!
//! `ImmediateTx` é a transação `BEGIN IMMEDIATE` usada por todos os domínios:
//! commit explícito ou ROLLBACK no Drop, como manda o protocolo de escritor
//! único do ADR-008.

use rusqlite::Connection;

use crate::StorageError;

/// Abre uma conexão de escrita com os mesmos PRAGMAs do escritor Node.
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
pub(crate) fn open_writable(path: impl AsRef<std::path::Path>) -> Result<Connection, StorageError> {
    let conn = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
    // Mesmos PRAGMAs de conexão do escritor Node (`SQLITE_SCHEMA_DDL`).
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; \
         PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=268435456; \
         PRAGMA journal_size_limit=67108864; PRAGMA wal_autocheckpoint=1000;",
    )?;
    Ok(conn)
}

/// Transação `BEGIN IMMEDIATE` sobre `&Connection` com ROLLBACK no Drop.
///
/// `rusqlite::Transaction` exige `&mut Connection`; os repositórios mantêm a
/// conexão por `&self` e a semântica é a mesma: commit explícito ou rollback
/// automático ao sair do escopo.
pub(crate) struct ImmediateTx<'a> {
    conn: &'a Connection,
    finished: bool,
}

impl<'a> ImmediateTx<'a> {
    pub(crate) fn begin(conn: &'a Connection) -> Result<Self, StorageError> {
        conn.execute_batch("BEGIN IMMEDIATE")?;
        Ok(Self {
            conn,
            finished: false,
        })
    }

    pub(crate) fn commit(mut self) -> Result<(), StorageError> {
        self.conn.execute_batch("COMMIT")?;
        self.finished = true;
        Ok(())
    }
}

impl Drop for ImmediateTx<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
    }
}
