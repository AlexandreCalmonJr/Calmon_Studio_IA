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
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

impl Migration {
    /// Mantém compatibilidade com o checksum publicado pelo registro legado
    /// `calmon-migrations-v1` para migrações SQL simples (v1-v5).
    fn checksum(&self) -> String {
        let name = serde_json::to_string(self.name).expect("nome de migração serializável");
        let sql = serde_json::to_string(&[self.sql]).expect("SQL de migração serializável");
        let payload = format!(
            "{{\"format\":\"calmon-migrations-v1\",\"version\":{},\"name\":{},\"sql\":{},\"guardedSql\":[],\"addColumns\":[],\"retention\":null}}",
            self.version, name, sql
        );
        Sha256::digest(payload.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
}

include!("schema_v1_v5.rs");
#[cfg(any(test, feature = "writer"))]
use crate::product_migrations_v6_v12::{
    PRODUCT_SCHEMA_MIGRATIONS_V6_V12 as PRODUCT_MIGRATIONS_V6_V12, PRODUCT_SCHEMA_MIGRATION_V13,
};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MigrationReport {
    pub applied_versions: Vec<i64>,
    pub current_version: i64,
}

/// Resultado do ciclo completo de backup, baseline e migração do banco principal.
#[cfg(feature = "writer")]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProductMigrationExecution {
    pub backup: Option<crate::BackupReport>,
    pub baseline_versions: Vec<i64>,
    pub migration: MigrationReport,
    pub workspace_databases_migrated: Vec<std::path::PathBuf>,
}

/// Aplica em ordem estritamente crescente; falhas revertem toda a transação.
///
/// A primeira inspeção acontece antes de criar o ledger. Assim, um banco
/// legado recusado por falta de baseline não sofre nem essa alteração.
pub fn run_migrations(
    conn: &mut Connection,
    migrations: &[Migration],
) -> Result<MigrationReport, StorageError> {
    validate(migrations)?;

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let ledger_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='calmon_schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    let user_version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let user_tables: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'calmon_schema_migrations'",
        [],
        |row| row.get(0),
    )?;

    if !ledger_exists && (user_version > 0 || user_tables > 0) {
        return Err(StorageError::InvalidPath(format!(
            "Banco existente (user_version={user_version}, tabelas={user_tables}) sem baseline; inventarie e registre baseline explicitamente."
        )));
    }

    if !ledger_exists {
        tx.execute_batch(LEDGER_SQL)?;
    }

    let count: i64 = tx.query_row("SELECT COUNT(*) FROM calmon_schema_migrations", [], |row| {
        row.get(0)
    })?;
    if count == 0 && (user_version > 0 || user_tables > 0) {
        return Err(StorageError::InvalidPath(format!(
            "Banco existente (user_version={user_version}, tabelas={user_tables}) com ledger vazio e sem baseline; inventarie e registre baseline explicitamente."
        )));
    }

    let mut current: i64 = tx.query_row(
        "SELECT COALESCE(MAX(version),0) FROM calmon_schema_migrations",
        [],
        |row| row.get(0),
    )?;
    if count > 0 && user_version != current {
        return Err(StorageError::InvalidPath(format!(
            "user_version ({user_version}) diverge da versão do ledger ({current}); reconciliação explícita necessária."
        )));
    }

    verify_declared_migrations(&tx, migrations)?;

    let mut report = MigrationReport::default();
    for migration in migrations {
        if migration.version <= current {
            continue;
        }
        tx.execute_batch(migration.sql)?;
        tx.execute(
            "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at) VALUES(?1,?2,?3,'applied',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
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

/// Executa a cadeia completa do produto (v1-v13) em uma única transação.
/// Bancos existentes sem ledger são recusados: exigem inventário, backup e
/// baseline explícitos. No startup manual, o bootstrap executa esta cadeia
/// automaticamente apenas quando o arquivo do banco ainda não existe.
#[cfg(any(test, feature = "writer"))]
pub fn run_product_migrations(
    conn: &mut Connection,
    now_ms: i64,
) -> Result<MigrationReport, StorageError> {
    use std::collections::HashMap;

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let ledger_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='calmon_schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    let user_version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let user_tables: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'calmon_schema_migrations'",
        [],
        |row| row.get(0),
    )?;

    if user_version > PRODUCT_SCHEMA_MIGRATION_V13.version {
        return Err(StorageError::InvalidPath(format!(
            "user_version {user_version} é mais novo que a versão suportada pelo runtime ({}).",
            PRODUCT_SCHEMA_MIGRATION_V13.version
        )));
    }
    if !ledger_exists && (user_tables > 0 || user_version > 0) {
        return Err(StorageError::InvalidPath(
            "Banco existente sem ledger: execute inventário e baseline após backup verificado."
                .into(),
        ));
    }
    if !ledger_exists {
        tx.execute_batch(LEDGER_SQL)?;
    }

    let mut statement = tx.prepare(
        "SELECT version,name,checksum,mode FROM calmon_schema_migrations ORDER BY version",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    })?;
    let mut recorded = HashMap::<i64, (String, String, String)>::new();
    for row in rows {
        let (version, name, checksum, mode) = row?;
        if recorded.insert(version, (name, checksum, mode)).is_some() {
            return Err(StorageError::InvalidPath(format!(
                "Ledger contém versão duplicada: {version}."
            )));
        }
    }
    drop(statement);

    if recorded.is_empty() && (user_tables > 0 || user_version > 0) {
        return Err(StorageError::InvalidPath(
            "Ledger vazio em banco existente/versionado: baseline após backup verificado é obrigatória.".into(),
        ));
    }
    if !recorded.is_empty() && !recorded.contains_key(&1) {
        return Err(StorageError::InvalidPath(
            "Ledger de banco existente não contém a migração inicial v1; adoção recusada.".into(),
        ));
    }

    let mut expected = HashMap::<i64, (String, String)>::new();
    for migration in PRODUCT_SCHEMA_MIGRATIONS_V1_V5 {
        expected.insert(
            migration.version,
            (migration.name.to_owned(), migration.checksum()),
        );
    }
    for migration in PRODUCT_MIGRATIONS_V6_V12 {
        let checksum = migration.checksum().map_err(|error| {
            StorageError::InvalidPath(format!("Checksum v{}: {error}", migration.version))
        })?;
        expected.insert(migration.version, (migration.name.to_owned(), checksum));
    }
    expected.insert(
        PRODUCT_SCHEMA_MIGRATION_V13.version,
        (
            PRODUCT_SCHEMA_MIGRATION_V13.name.to_owned(),
            PRODUCT_SCHEMA_MIGRATION_V13
                .checksum()
                .map_err(|error| StorageError::InvalidPath(format!("Checksum v13: {error}")))?,
        ),
    );

    for (version, (name, checksum, mode)) in &recorded {
        let Some((expected_name, expected_checksum)) = expected.get(version) else {
            return Err(StorageError::InvalidPath(format!(
                "Ledger contém migração v{version} desconhecida; atualize o aplicativo antes de abrir o banco."
            )));
        };
        if name != expected_name || checksum != expected_checksum {
            return Err(StorageError::InvalidPath(format!(
                "Migração v{version} diverge do registro publicado (nome/checksum)."
            )));
        }
        if mode != "applied" && mode != "baseline" {
            return Err(StorageError::InvalidPath(format!(
                "Modo inválido no ledger para a migração v{version}."
            )));
        }
    }

    let current = recorded.keys().copied().max().unwrap_or(0);
    // Bancos históricos podem ter user_version=5 e ledger até v12: o ledger é
    // a fonte de verdade. Só recusamos user_version acima do ledger.
    if !recorded.is_empty() && user_version > current {
        return Err(StorageError::InvalidPath(format!(
            "user_version ({user_version}) está à frente do ledger ({current}); reconciliação manual necessária."
        )));
    }

    let mut report = MigrationReport::default();
    for migration in PRODUCT_SCHEMA_MIGRATIONS_V1_V5 {
        if recorded.contains_key(&migration.version) {
            continue;
        }
        tx.execute_batch(migration.sql)?;
        tx.execute(
            "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at) VALUES(?1,?2,?3,'applied',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            rusqlite::params![migration.version, migration.name, migration.checksum()],
        )?;
        report.applied_versions.push(migration.version);
    }
    for migration in PRODUCT_MIGRATIONS_V6_V12 {
        if recorded.contains_key(&migration.version) {
            continue;
        }
        let checksum = migration.checksum().map_err(|error| {
            StorageError::InvalidPath(format!("Checksum v{}: {error}", migration.version))
        })?;
        migration.apply(&tx, now_ms)?;
        tx.execute(
            "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at) VALUES(?1,?2,?3,'applied',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            rusqlite::params![migration.version, migration.name, checksum],
        )?;
        report.applied_versions.push(migration.version);
    }
    if !recorded.contains_key(&PRODUCT_SCHEMA_MIGRATION_V13.version) {
        let checksum = PRODUCT_SCHEMA_MIGRATION_V13
            .checksum()
            .map_err(|error| StorageError::InvalidPath(format!("Checksum v13: {error}")))?;
        PRODUCT_SCHEMA_MIGRATION_V13.apply(&tx, now_ms)?;
        tx.execute(
            "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at) VALUES(?1,?2,?3,'applied',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            rusqlite::params![PRODUCT_SCHEMA_MIGRATION_V13.version, PRODUCT_SCHEMA_MIGRATION_V13.name, checksum],
        )?;
        report
            .applied_versions
            .push(PRODUCT_SCHEMA_MIGRATION_V13.version);
    }

    for migration in PRODUCT_SCHEMA_MIGRATIONS_V1_V5 {
        if !product_migration_v1_v5_is_applied(&tx, migration.version)? {
            return Err(StorageError::InvalidPath(format!(
                "Schema não corresponde à migração v{} ({}); transação revertida.",
                migration.version, migration.name
            )));
        }
    }
    for migration in PRODUCT_MIGRATIONS_V6_V12 {
        if migration.version == 7 {
            continue;
        }
        if !migration.is_applied(&tx)? {
            return Err(StorageError::InvalidPath(format!(
                "Schema não corresponde à migração v{} ({}); transação revertida.",
                migration.version, migration.name
            )));
        }
    }
    if !PRODUCT_SCHEMA_MIGRATION_V13.is_applied(&tx)? {
        return Err(StorageError::InvalidPath(
            "Schema assistant_intent_notifications incompatível com v13; transação revertida."
                .into(),
        ));
    }

    verify_ledger(&tx)?;
    let final_version = expected.keys().copied().max().unwrap_or(0);
    tx.pragma_update(None, "user_version", final_version)?;
    tx.commit()?;
    report.current_version = final_version;
    Ok(report)
}

/// Abre o banco principal e executa backup/baseline/migrações sob o lease
/// exclusivo Rust. Destinado ao bootstrap opt-in do runtime desktop.
#[cfg(feature = "writer")]
pub fn migrate_product_database_at_path(
    db_path: &std::path::Path,
    backups_dir: &std::path::Path,
    now_ms: i64,
) -> Result<ProductMigrationExecution, StorageError> {
    use crate::writer_lease::{WriterCoordinator, WriterMode};
    use rusqlite::OpenFlags;

    let db_parent = db_path.parent().ok_or_else(|| {
        StorageError::InvalidPath(format!("Banco sem diretório pai: {}", db_path.display()))
    })?;
    let data_dir = std::env::var_os("SQLITE_DATA_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| db_parent.to_path_buf());
    std::fs::create_dir_all(&data_dir).map_err(|source| StorageError::Io {
        path: data_dir.clone(),
        source,
    })?;
    std::fs::create_dir_all(db_parent).map_err(|source| StorageError::Io {
        path: db_parent.to_path_buf(),
        source,
    })?;

    let coordinator = WriterCoordinator::new(&data_dir);
    let lease_deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let lease = loop {
        match coordinator.acquire(WriterMode::Rust) {
            Ok(lease) => break lease,
            Err(crate::writer_lease::LeaseError::Busy { retry_after_ms, .. })
                if retry_after_ms > 0 && std::time::Instant::now() < lease_deadline =>
            {
                let remaining = lease_deadline.saturating_duration_since(std::time::Instant::now());
                let wait =
                    std::time::Duration::from_millis(retry_after_ms.min(10_000)).min(remaining);
                std::thread::sleep(wait);
            }
            Err(error) => {
                return Err(StorageError::InvalidPath(format!(
                    "Não foi possível adquirir lease SQLite em até 30 segundos: {error}"
                )));
            }
        }
    };

    let operation = (|| {
        let mut conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;")?;
        // O backup é a primeira operação que pode alterar o estado SQLite.
        let mut report = migrate_product_database_with_backup(&mut conn, backups_dir, now_ms)?;
        let workspace_root = data_dir.join("workspaces");
        report.workspace_databases_migrated =
            crate::workspace_memory::migrate_workspace_databases(&workspace_root, backups_dir)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             PRAGMA foreign_keys=ON;
             PRAGMA wal_autocheckpoint=1000;",
        )?;
        drop(conn);
        Ok(report)
    })();

    let release = lease.release().map_err(|error| {
        StorageError::InvalidPath(format!("Falha ao liberar lease SQLite: {error}"))
    });
    match (operation, release) {
        (Ok(report), Ok(())) => Ok(report),
        (Err(error), _) => Err(error),
        (Ok(_), Err(error)) => Err(error),
    }
}

/// Executa o fluxo seguro do banco principal. O chamador deve possuir o
/// WriterLease do diretório de dados durante toda a chamada.
#[cfg(feature = "writer")]
pub fn migrate_product_database_with_backup(
    conn: &mut Connection,
    backups_dir: &std::path::Path,
    now_ms: i64,
) -> Result<ProductMigrationExecution, StorageError> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let ledger_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='calmon_schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    let user_version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let user_tables: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'calmon_schema_migrations'",
        [],
        |row| row.get(0),
    )?;
    let ledger_count: i64 = if ledger_exists {
        conn.query_row("SELECT COUNT(*) FROM calmon_schema_migrations", [], |row| {
            row.get(0)
        })?
    } else {
        0
    };
    let current = if ledger_count > 0 {
        conn.query_row(
            "SELECT COALESCE(MAX(version),0) FROM calmon_schema_migrations",
            [],
            |row| row.get(0),
        )?
    } else {
        0
    };

    let needs_backup = user_tables > 0
        && (current < PRODUCT_SCHEMA_MIGRATION_V13.version
            || user_version != PRODUCT_SCHEMA_MIGRATION_V13.version
            || !ledger_exists
            || ledger_count == 0);
    let mut backup = None;
    let mut baseline_versions = Vec::new();

    if needs_backup {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        std::fs::create_dir_all(backups_dir).map_err(|source| StorageError::Io {
            path: backups_dir.to_path_buf(),
            source,
        })?;
        let base_name = format!(
            "brain-pre-migration-v{}-to-v13-{stamp}-{}",
            current,
            std::process::id(),
        );
        let mut backup_path = backups_dir.join(format!("{base_name}.db"));
        let mut suffix = 1u32;
        while backup_path.exists() {
            backup_path = backups_dir.join(format!("{base_name}-{suffix}.db"));
            suffix = suffix.saturating_add(1);
        }
        let report = crate::backup_verified(conn, &backup_path)?;
        if !ledger_exists || ledger_count == 0 {
            baseline_versions = baseline_product_schema_after_backup(conn, &report)?;
        }
        backup = Some(report);
    }

    let migration = run_product_migrations(conn, now_ms)?;
    Ok(ProductMigrationExecution {
        backup,
        baseline_versions,
        migration,
        workspace_databases_migrated: Vec::new(),
    })
}

/// Baseline direta disponível apenas nos testes. Em runtime, use o fluxo
/// que exige backup verificado.
#[cfg(test)]
pub fn baseline_existing_schema(
    conn: &mut Connection,
    version: i64,
    name: &str,
    schema_fingerprint: &str,
) -> Result<(), StorageError> {
    baseline_existing_schema_inner(conn, version, name, schema_fingerprint)
}

/// Registra schema existente sem executar DDL/DML. Exige decisão explícita.
#[cfg(test)]
fn baseline_existing_schema_inner(
    conn: &mut Connection,
    version: i64,
    name: &str,
    schema_fingerprint: &str,
) -> Result<(), StorageError> {
    if version <= 0 || name.trim().is_empty() || schema_fingerprint.trim().is_empty() {
        return Err(StorageError::InvalidPath(
            "Baseline exige versão positiva, nome e fingerprint.".into(),
        ));
    }

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let ledger_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='calmon_schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    let current: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let user_tables: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        [],
        |row| row.get(0),
    )?;
    if user_tables == 0 {
        return Err(StorageError::InvalidPath(
            "Baseline recusado: banco sem tabelas de produto.".into(),
        ));
    }

    if current != 0 && current != version {
        return Err(StorageError::InvalidPath(format!(
            "user_version {current} difere do baseline {version}."
        )));
    }

    if !ledger_exists {
        tx.execute_batch(LEDGER_SQL)?;
    }

    let count: i64 = tx.query_row("SELECT COUNT(*) FROM calmon_schema_migrations", [], |row| {
        row.get(0)
    })?;
    if count != 0 {
        return Err(StorageError::InvalidPath(
            "Baseline recusado: ledger já preenchido.".into(),
        ));
    }

    tx.execute(
        "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at) VALUES(?1,?2,?3,'baseline',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        rusqlite::params![version, name, schema_fingerprint],
    )?;
    tx.pragma_update(None, "user_version", version)?;
    tx.commit()?;
    Ok(())
}

/// Registra baseline v1-v13 somente após backup verificável da mesma origem.
/// A versão continua sendo uma decisão explícita do operador após auditoria do schema;
/// este método prova a cópia e que a origem não mudou desde o backup.
#[cfg(any(test, feature = "writer"))]
pub fn baseline_product_schema_after_backup(
    conn: &mut Connection,
    backup: &crate::BackupReport,
) -> Result<Vec<i64>, StorageError> {
    use crate::product_migrations_v6_v12::{
        PRODUCT_SCHEMA_MIGRATIONS_V6_V12, PRODUCT_SCHEMA_MIGRATION_V13,
    };

    let source_fingerprint = backup.source_fingerprint.as_ref().ok_or_else(|| {
        StorageError::InvalidPath(
            "Backup sem fingerprint de origem; gere-o por backup_verified.".into(),
        )
    })?;
    let verified = crate::verify_backup(&backup.path)?;
    if verified.checksum != backup.checksum || verified.bytes != backup.bytes {
        return Err(StorageError::Backup {
            path: backup.path.clone(),
            detail: "manifesto do backup não corresponde mais ao arquivo.".into(),
        });
    }
    let current_fingerprint = crate::recovery::fingerprint_connection(conn)?;
    let backup_fingerprint = crate::fingerprint(&backup.path)?;
    if &current_fingerprint != source_fingerprint || &backup_fingerprint != source_fingerprint {
        return Err(StorageError::Backup {
            path: backup.path.clone(),
            detail: "origem alterada ou backup divergente; baseline recusado.".into(),
        });
    }

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let user_version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if user_version > PRODUCT_SCHEMA_MIGRATION_V13.version {
        return Err(StorageError::InvalidPath(format!(
            "user_version {user_version} é mais novo que a cadeia suportada."
        )));
    }
    let user_tables: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'calmon_schema_migrations'",
        [],
        |row| row.get(0),
    )?;
    if user_tables == 0 {
        return Err(StorageError::InvalidPath(
            "Baseline recusada: banco não contém schema de produto.".into(),
        ));
    }

    let ledger_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='calmon_schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    if !ledger_exists {
        tx.execute_batch(LEDGER_SQL)?;
    }
    let ledger_count: i64 =
        tx.query_row("SELECT COUNT(*) FROM calmon_schema_migrations", [], |row| {
            row.get(0)
        })?;
    if ledger_count != 0 {
        return Err(StorageError::InvalidPath(
            "Baseline recusada: ledger já possui registros; preserve e valide o histórico existente.".into(),
        ));
    }

    let mut baseline = Vec::<(i64, String, String)>::new();
    for migration in PRODUCT_SCHEMA_MIGRATIONS_V1_V5 {
        if product_migration_v1_v5_is_applied(&tx, migration.version)? {
            baseline.push((
                migration.version,
                migration.name.to_owned(),
                migration.checksum(),
            ));
        }
    }
    for migration in PRODUCT_SCHEMA_MIGRATIONS_V6_V12 {
        if migration.is_applied(&tx)? {
            let checksum = migration.checksum().map_err(|error| {
                StorageError::InvalidPath(format!("Checksum v{}: {error}", migration.version))
            })?;
            baseline.push((migration.version, migration.name.to_owned(), checksum));
        }
    }
    if PRODUCT_SCHEMA_MIGRATION_V13.is_applied(&tx)? {
        let checksum = PRODUCT_SCHEMA_MIGRATION_V13
            .checksum()
            .map_err(|error| StorageError::InvalidPath(format!("Checksum v13: {error}")))?;
        baseline.push((
            PRODUCT_SCHEMA_MIGRATION_V13.version,
            PRODUCT_SCHEMA_MIGRATION_V13.name.to_owned(),
            checksum,
        ));
    }

    if !baseline.iter().any(|(version, _, _)| *version == 1) {
        return Err(StorageError::InvalidPath(
            "Baseline recusada: schema inicial v1 não foi reconhecido integralmente.".into(),
        ));
    }
    let highest = baseline
        .iter()
        .map(|(version, _, _)| *version)
        .max()
        .unwrap_or(0);
    if user_version > highest {
        return Err(StorageError::InvalidPath(format!(
            "user_version {user_version} está à frente do schema reconhecido (v{highest}); revisão manual necessária."
        )));
    }

    for (version, name, checksum) in &baseline {
        tx.execute(
            "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at) VALUES(?1,?2,?3,'baseline',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            rusqlite::params![version, name, checksum],
        )?;
    }
    tx.pragma_update(None, "user_version", highest)?;
    tx.commit()?;
    Ok(baseline
        .into_iter()
        .map(|(version, _, _)| version)
        .collect())
}

fn validate(migrations: &[Migration]) -> Result<(), StorageError> {
    let mut previous = 0;
    for migration in migrations {
        if migration.version <= previous
            || migration.name.trim().is_empty()
            || migration.sql.trim().is_empty()
        {
            return Err(StorageError::InvalidPath(
                "Migrações precisam de versões crescentes e nome/SQL não vazios.".into(),
            ));
        }
        previous = migration.version;
    }
    Ok(())
}

fn verify_declared_migrations(
    conn: &Connection,
    migrations: &[Migration],
) -> Result<(), StorageError> {
    for migration in migrations {
        let stored: Option<(String, String)> = conn
            .query_row(
                "SELECT checksum, mode FROM calmon_schema_migrations WHERE version=?1",
                [migration.version],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;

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
    let mut stmt = conn
        .prepare("SELECT version,name,checksum FROM calmon_schema_migrations ORDER BY version")?;
    let mut rows = stmt.query([])?;
    let mut previous = 0;

    while let Some(row) = rows.next()? {
        let version: i64 = row.get(0)?;
        let name: String = row.get(1)?;
        let checksum: String = row.get(2)?;
        if version <= previous || name.trim().is_empty() || checksum.trim().is_empty() {
            return Err(StorageError::InvalidPath(
                "Ledger contém registro inválido.".into(),
            ));
        }
        previous = version;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{baseline_existing_schema, run_migrations, Migration};
    use rusqlite::Connection;

    fn seed_product_v1_v12(db: &mut Connection) {
        use super::{PRODUCT_MIGRATIONS_V6_V12, PRODUCT_SCHEMA_MIGRATIONS_V1_V5};
        db.execute_batch(
            "CREATE TABLE calmon_schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                checksum TEXT NOT NULL,
                mode TEXT NOT NULL CHECK (mode IN ('applied','baseline')),
                applied_at TEXT NOT NULL
            );",
        )
        .unwrap();

        let tx = db.transaction().unwrap();
        for migration in PRODUCT_SCHEMA_MIGRATIONS_V1_V5 {
            tx.execute_batch(migration.sql).unwrap();
            tx.execute(
                "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at)
                 VALUES(?1,?2,?3,'applied','2026-12-30T00:00:00.000Z')",
                rusqlite::params![migration.version, migration.name, migration.checksum()],
            )
            .unwrap();
        }
        for migration in PRODUCT_MIGRATIONS_V6_V12 {
            migration.apply(&tx, 1_800_000_000_000).unwrap();
            tx.execute(
                "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at)
                 VALUES(?1,?2,?3,'applied','2026-12-30T00:00:00.000Z')",
                rusqlite::params![
                    migration.version,
                    migration.name,
                    migration.checksum().unwrap()
                ],
            )
            .unwrap();
        }
        tx.pragma_update(None, "user_version", 12).unwrap();
        tx.commit().unwrap();
    }

    fn seed_legacy_product_schema_without_ledger(db: &mut Connection) {
        use super::{PRODUCT_MIGRATIONS_V6_V12, PRODUCT_SCHEMA_MIGRATIONS_V1_V5};
        let tx = db.transaction().unwrap();
        for migration in PRODUCT_SCHEMA_MIGRATIONS_V1_V5 {
            tx.execute_batch(migration.sql).unwrap();
        }
        for migration in PRODUCT_MIGRATIONS_V6_V12 {
            migration.apply(&tx, 1_800_000_000_000).unwrap();
        }
        tx.execute(
            "INSERT INTO audit_logs(id,action,actor,resource,detail,created_at)
             VALUES('audit-keep','migration-test','admin','brain','preservar','2026-12-30T00:00:00.000Z')",
            [],
        ).unwrap();
        tx.pragma_update(None, "user_version", 5).unwrap();
        tx.commit().unwrap();
    }

    fn insert_v13_baseline(db: &Connection) {
        let migration = &super::PRODUCT_SCHEMA_MIGRATION_V13;
        db.execute(
            "INSERT INTO calmon_schema_migrations(version,name,checksum,mode,applied_at)
             VALUES(?1,?2,?3,'baseline','2026-12-30T00:00:00.000Z')",
            rusqlite::params![
                migration.version,
                migration.name,
                migration.checksum().unwrap()
            ],
        )
        .unwrap();
        db.pragma_update(None, "user_version", 13).unwrap();
    }

    #[test]
    fn applies_migration_and_records_checksum() {
        let mut db = Connection::open_in_memory().unwrap();
        let report = run_migrations(
            &mut db,
            &[Migration {
                version: 1,
                name: "sample",
                sql: "CREATE TABLE sample(id INTEGER);",
            }],
        )
        .unwrap();
        assert_eq!(report.applied_versions, vec![1]);
        let mode: String = db
            .query_row(
                "SELECT mode FROM calmon_schema_migrations WHERE version=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(mode, "applied");
    }

    #[test]
    fn baseline_is_explicit_and_preserves_existing_schema() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE legacy_data(value TEXT);")
            .unwrap();
        baseline_existing_schema(&mut db, 12, "legacy-v12", "sha256:audited-schema").unwrap();
        let exists: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='legacy_data'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(exists, 1);
    }

    #[test]
    fn legacy_baseline_recognizes_each_version_after_verified_backup() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("brain.db");
        let mut db = crate::open_writable(&db_path).unwrap();
        seed_legacy_product_schema_without_ledger(&mut db);

        let backup_path = dir.path().join("backups").join("brain-pre-migration.db");
        let backup = crate::backup_verified(&db, &backup_path).unwrap();
        let baseline = super::baseline_product_schema_after_backup(&mut db, &backup).unwrap();
        assert_eq!(baseline, vec![1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12]);

        let report = super::run_product_migrations(&mut db, 1_800_000_000_000).unwrap();
        assert_eq!(report.applied_versions, vec![7, 13]);
        let preserved: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM audit_logs WHERE id='audit-keep'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(preserved, 1);
        assert!(backup_path.is_file());
    }

    #[test]
    fn product_migrations_apply_v13_to_legacy_v12_ledger() {
        let mut db = Connection::open_in_memory().unwrap();
        seed_product_v1_v12(&mut db);
        let report = super::run_product_migrations(&mut db, 1_800_000_000_000).unwrap();
        assert_eq!(report.applied_versions, vec![13]);
        assert_eq!(report.current_version, 13);
        let columns: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('assistant_intent_notifications')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(columns, 12);
    }

    #[test]
    fn product_migrations_accept_historical_user_version_5_with_ledger_v12() {
        let mut db = Connection::open_in_memory().unwrap();
        seed_product_v1_v12(&mut db);
        db.pragma_update(None, "user_version", 5).unwrap();
        let report = super::run_product_migrations(&mut db, 1_800_000_000_000).unwrap();
        assert_eq!(report.applied_versions, vec![13]);
        let version: i64 = db
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 13);
    }

    #[test]
    fn product_migrations_support_legacy_ledger_without_applied_at_default() {
        let mut db = Connection::open_in_memory().unwrap();
        seed_product_v1_v12(&mut db);
        let report = super::run_product_migrations(&mut db, 1_800_000_000_000).unwrap();
        assert_eq!(report.applied_versions, vec![13]);
        let applied_at: String = db
            .query_row(
                "SELECT applied_at FROM calmon_schema_migrations WHERE version=13",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!applied_at.is_empty());
    }

    #[test]
    fn product_v13_baseline_refuses_incomplete_notifications_schema() {
        let mut db = Connection::open_in_memory().unwrap();
        seed_product_v1_v12(&mut db);
        db.execute_batch("CREATE TABLE assistant_intent_notifications(id TEXT PRIMARY KEY);")
            .unwrap();
        insert_v13_baseline(&db);
        assert!(super::run_product_migrations(&mut db, 1_800_000_000_000)
            .unwrap_err()
            .to_string()
            .contains("assistant_intent_notifications"));
        let version: i64 = db
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 13);
        let columns: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('assistant_intent_notifications')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(columns, 1);
    }

    #[test]
    fn product_v13_baseline_requires_unique_user_dedupe_constraint() {
        let mut db = Connection::open_in_memory().unwrap();
        seed_product_v1_v12(&mut db);
        db.execute_batch(
            "CREATE TABLE assistant_intent_notifications (
                id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,
                title TEXT NOT NULL, body TEXT NOT NULL, source_type TEXT,
                source_id TEXT, dedupe_key TEXT, status TEXT NOT NULL DEFAULT 'unread',
                scheduled_for TEXT, created_at TEXT NOT NULL, delivered_at TEXT
             );",
        )
        .unwrap();
        insert_v13_baseline(&db);
        let error = super::run_product_migrations(&mut db, 1_800_000_000_000).unwrap_err();
        assert!(error.to_string().contains("assistant_intent_notifications"));
    }

    #[test]
    fn product_v13_refuses_incomplete_lazy_notifications_table_and_rolls_back() {
        let mut db = Connection::open_in_memory().unwrap();
        seed_product_v1_v12(&mut db);
        db.execute_batch("CREATE TABLE assistant_intent_notifications(id TEXT PRIMARY KEY);")
            .unwrap();
        assert!(super::run_product_migrations(&mut db, 1_800_000_000_000).is_err());
        let version: i64 = db
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 12);
        let columns: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('assistant_intent_notifications')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(columns, 1);
    }

    #[test]
    fn refuses_implicit_baseline_for_versioned_database_without_creating_ledger() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "user_version", 7).unwrap();
        assert!(run_migrations(&mut db, &[])
            .unwrap_err()
            .to_string()
            .contains("baseline"));
        let ledger_exists: i64 = db.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='calmon_schema_migrations'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(ledger_exists, 0);
    }

    #[test]
    fn refuses_existing_schema_without_baseline_and_preserves_it_unchanged() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE legacy_data(value TEXT);")
            .unwrap();
        assert!(run_migrations(&mut db, &[])
            .unwrap_err()
            .to_string()
            .contains("baseline"));
        let tables: i64 = db.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(tables, 1);
    }

    #[test]
    fn refuses_user_version_that_diverges_from_existing_ledger() {
        let mut db = Connection::open_in_memory().unwrap();
        // O baseline exige ao menos uma tabela de produto (schema legado).
        db.execute_batch("CREATE TABLE legacy_product(id INTEGER PRIMARY KEY);")
            .unwrap();
        baseline_existing_schema(&mut db, 4, "legacy-v4", "sha256:audited-schema").unwrap();
        db.pragma_update(None, "user_version", 3).unwrap();
        assert!(run_migrations(&mut db, &[])
            .unwrap_err()
            .to_string()
            .contains("diverge"));
    }

    #[test]
    fn migration_error_rolls_back_ddl_and_ledger() {
        let mut db = Connection::open_in_memory().unwrap();
        let result = run_migrations(
            &mut db,
            &[Migration {
                version: 1,
                name: "broken",
                sql: "CREATE TABLE rolled_back(id); INVALID SQL;",
            }],
        );
        assert!(result.is_err());
        let count: i64 = db.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('rolled_back','calmon_schema_migrations')",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(count, 0);
    }
}
