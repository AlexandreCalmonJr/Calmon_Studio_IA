//! Registro e execução transacional de migrações SQLite.
//!
//! A infraestrutura não presume o schema legado. Bancos existentes exigem
//! baseline explícito após inventário e backup verificado.

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use crate::StorageError;

const LEDGER_SQL: &str = "CREATE TABLE IF NOT EXISTS calmon_schema_migrations (
 version INTEGER PRIMARY KEY,
 name TEXT NOT NULL,
 checksum TEXT NOT NULL,
 mode TEXT NOT NULL CHECK (mode IN ('applied','baseline')),
 applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);";

#[derive(Debug, Clone, Copy)]
pub struct Migration { pub version: i64, pub name: &'static str, pub sql: &'static str }

impl Migration {
    fn checksum(&self) -> String {
        Sha256::digest(self.sql.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MigrationReport { pub applied_versions: Vec<i64>, pub current_version: i64 }

/// Aplica em ordem estritamente crescente; falhas revertem toda a transação.
pub fn run_migrations(conn: &mut Connection, migrations: &[Migration]) -> Result<MigrationReport, StorageError> {
    validate(migrations)?;
    conn.execute_batch(LEDGER_SQL)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let count: i64 = tx.query_row("SELECT COUNT(*) FROM calmon_schema_migrations", [], |r| r.get(0))?;
    let user_version: i64 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
    let user_tables: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'calmon_schema_migrations'",
        [],
        |row| row.get(0),
    )?;
    if count == 0 && (user_version > 0 || user_tables > 0) {
        return Err(StorageError::InvalidPath(format!(
            "Banco existente (user_version={user_version}, tabelas={user_tables}) sem baseline; inventarie e registre baseline explicitamente."
        )));
    }
    let mut current: i64 = tx.query_row("SELECT COALESCE(MAX(version),0) FROM calmon_schema_migrations", [], |r| r.get(0))?;
    verify_declared_migrations(&tx, migrations)?;
    let mut report = MigrationReport::default();
    for migration in migrations.iter().filter(|m| m.version > current) {
        tx.execute_batch(migration.sql)?;
        tx.execute(
            "INSERT INTO calmon_schema_migrations(version,name,checksum,mode) VALUES(?1,?2,?3,'applied')",
            rusqlite::params![migration.version, migration.name, migration.checksum()],
        )?;
        current = migration.version;
        report.applied_versions.push(current);
    }
    verify_ledger(&tx)?;
    tx.pragma_update(None, "user_version", current)?;
    tx.commit()?;
    report.current_version = current;
    Ok(report)
}

/// Registra schema existente sem executar DDL/DML. Exige decisão explícita.
pub fn baseline_existing_schema(
    conn: &mut Connection, version: i64, name: &str, schema_fingerprint: &str,
) -> Result<(), StorageError> {
    if version <= 0 || name.trim().is_empty() || schema_fingerprint.trim().is_empty() {
        return Err(StorageError::InvalidPath("Baseline exige versão positiva, nome e fingerprint.".into()));
    }
    conn.execute_batch(LEDGER_SQL)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let count: i64 = tx.query_row("SELECT COUNT(*) FROM calmon_schema_migrations", [], |r| r.get(0))?;
    if count != 0 { return Err(StorageError::InvalidPath("Baseline recusado: ledger já preenchido.".into())); }
    let current: i64 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if current != 0 && current != version {
        return Err(StorageError::InvalidPath(format!("user_version {current} difere do baseline {version}.")));
    }
    tx.execute(
        "INSERT INTO calmon_schema_migrations(version,name,checksum,mode) VALUES(?1,?2,?3,'baseline')",
        rusqlite::params![version, name, schema_fingerprint],
    )?;
    tx.pragma_update(None, "user_version", version)?;
    tx.commit()?;
    Ok(())
}

fn validate(migrations: &[Migration]) -> Result<(), StorageError> {
    let mut previous = 0;
    for m in migrations {
        if m.version <= previous || m.name.trim().is_empty() || m.sql.trim().is_empty() {
            return Err(StorageError::InvalidPath("Migrações precisam de versões crescentes e nome/SQL não vazios.".into()));
        }
        previous = m.version;
    }
    Ok(())
}

fn verify_declared_migrations(
    conn: &Connection,
    migrations: &[Migration],
) -> Result<(), StorageError> {
    for migration in migrations {
        let stored: Option<(String, String)> = conn.query_row(
            "SELECT checksum, mode FROM calmon_schema_migrations WHERE version=?1",
            [migration.version],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        if let Some((checksum, mode)) = stored {
            if mode == "applied" && checksum != migration.checksum() {
                return Err(StorageError::InvalidPath(format!(
                    "Checksum divergente na migração {} ({}); migração aplicada não pode ser alterada.",
                    migration.version, migration.name
                )));
            }
        }
    }
    Ok(())
}

fn verify_ledger(conn: &Connection) -> Result<(), StorageError> {
    let mut stmt = conn.prepare("SELECT version,name,checksum FROM calmon_schema_migrations ORDER BY version")?;
    let mut rows = stmt.query([])?;
    let mut previous = 0;
    while let Some(row) = rows.next()? {
        let version: i64 = row.get(0)?;
        let name: String = row.get(1)?;
        let checksum: String = row.get(2)?;
        if version <= previous || name.trim().is_empty() || checksum.trim().is_empty() {
            return Err(StorageError::InvalidPath("Ledger contém registro inválido.".into()));
        }
        previous = version;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{baseline_existing_schema, run_migrations, Migration};
    use rusqlite::Connection;

    #[test]
    fn applies_migration_and_records_checksum() {
        let mut db = Connection::open_in_memory().unwrap();
        let report = run_migrations(&mut db, &[Migration { version: 1, name: "sample", sql: "CREATE TABLE sample(id INTEGER);" }]).unwrap();
        assert_eq!(report.applied_versions, vec![1]);
        let mode: String = db.query_row("SELECT mode FROM calmon_schema_migrations WHERE version=1", [], |r| r.get(0)).unwrap();
        assert_eq!(mode, "applied");
    }

    #[test]
    fn baseline_is_explicit_and_preserves_existing_schema() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE legacy_data(value TEXT);").unwrap();
        baseline_existing_schema(&mut db, 12, "legacy-v12", "sha256:audited-schema").unwrap();
        let exists: i64 = db.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name='legacy_data'", [], |r| r.get(0)).unwrap();
        assert_eq!(exists, 1);
    }

    #[test]
    fn refuses_implicit_baseline_for_versioned_database() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "user_version", 7).unwrap();
        assert!(run_migrations(&mut db, &[]).unwrap_err().to_string().contains("baseline"));
    }

    #[test]
    fn refuses_existing_schema_without_baseline_even_when_user_version_is_zero() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE legacy_data(value TEXT);").unwrap();
        let err = run_migrations(&mut db, &[Migration {
            version: 1, name: "must_not_run", sql: "CREATE TABLE unexpected(id INTEGER);"
        }]).unwrap_err();
        assert!(err.to_string().contains("sem baseline"));
        let exists: i64 = db.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='unexpected'",
            [], |r| r.get(0)
        ).unwrap();
        assert_eq!(exists, 0);
    }

    #[test]
    fn migration_error_rolls_back_ddl() {
        let mut db = Connection::open_in_memory().unwrap();
        let result = run_migrations(&mut db, &[Migration { version: 1, name: "broken", sql: "CREATE TABLE rolled_back(id); INVALID SQL;" }]);
        assert!(result.is_err());
        let count: i64 = db.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name='rolled_back'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }
}
