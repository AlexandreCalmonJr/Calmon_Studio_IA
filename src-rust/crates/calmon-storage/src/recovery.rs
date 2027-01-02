//! Recuperação e backup verificado do SQLite (Fase 5, portas G6/G7).
//!
//! O runtime do `calmon-api` continua READ-ONLY: só a inspeção de integridade
//! ([`inspect_integrity`]) e o fingerprint de conteúdo ([`fingerprint`]) estão
//! sempre disponíveis. Quarentena/recriação continuam restritas a testes. O backup verificável pode ser
//! habilitado explicitamente com a feature `writer` (ou `test-writable` em testes).
//! (mesma regra do [`crate::test_support`]).
//!
//! Política de quarentena, alinhada ao fluxo normal documentado do Node em
//! `server/brain/sqliteBrainSchema.ts:116-186`. Em falha de diretório ou rename,
//! Rust aborta e preserva o original; a paridade desse caminho de erro no Node
//! ainda precisa ser confirmada diretamente no código-fonte:
//! 1. abre e roda `quick_check`; corrupção (`SQLITE_CORRUPT`/`SQLITE_NOTADB`,
//!    "malformed", "not a database");
//! 2. se existem `-wal`/`-shm`, move-os para `backups/` como
//!    `corrupted-wal-<stamp>-<arquivo>` e tenta de novo (o banco principal é
//!    preservado);
//! 3. se continua corrompido, move banco + sidecars como
//!    `corrupted-db-<stamp>-<arquivo>` e recria um banco vazio.
//!
//! Diferença declarada: o Node usa timestamp ISO; aqui o stamp é
//! milissegundos desde a epoch (o nome é só evidência, não fonte de verdade).
//!
//! Limitações:
//! - O checksum do backup é FNV-1a 64 (não criptográfico); serve para detectar
//!   corrupção acidental, não adulteração intencional.
//! - O fingerprint cobre tabelas comuns (`SELECT *` na ordem natural de
//!   armazenamento); não normaliza ordem de linhas de tabelas `WITHOUT ROWID`.
//! - `VACUUM INTO` exige destino inexistente e espaço livre igual ao banco.
//! - Disco cheio e falha de I/O durante backup não têm teste dedicado.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};

use crate::StorageError;

/// `PRAGMA quick_check` (varredura rápida de integridade).
pub const QUICK_CHECK_SQL: &str = "PRAGMA quick_check";
/// `PRAGMA integrity_check` (varredura completa).
pub const INTEGRITY_CHECK_SQL: &str = "PRAGMA integrity_check";

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

/// Resultado de integridade de um banco.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntegrityReport {
    pub quick_check: String,
    pub integrity_check: String,
    pub user_version: i64,
}

/// Foto do conteúdo de um banco (tabelas, contagem e digest por tabela).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatabaseFingerprint {
    pub user_version: i64,
    /// Digest do catálogo SQLite (tabelas, índices, views e triggers).
    pub schema_digest: u64,
    pub tables: BTreeMap<String, TableFingerprint>,
}

/// Contagem + digest FNV-1a das linhas de uma tabela.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TableFingerprint {
    pub rows: i64,
    pub digest: u64,
}

/// Manifesto de um backup verificado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupReport {
    pub path: PathBuf,
    pub bytes: u64,
    /// FNV-1a 64 do arquivo (acidental, não criptográfico).
    pub checksum: u64,
    pub user_version: i64,
    pub created_at_ms: u128,
    pub quick_check: String,
    pub integrity_check: String,
    pub tables: BTreeMap<String, i64>,
    /// Fingerprint da origem capturado antes do VACUUM INTO; ausente em verify_backup isolado.
    pub source_fingerprint: Option<DatabaseFingerprint>,
}

/// Resultado da abertura com quarentena.
#[cfg(any(test, feature = "test-writable"))]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct QuarantineOutcome {
    /// Arquivos movidos para `backups/` (destino final).
    pub quarantined: Vec<PathBuf>,
    /// `true` quando o banco original foi quarentenado e recriado vazio.
    pub recreated: bool,
}

/// Abre `path` em modo READ-ONLY e roda `quick_check` + `integrity_check`.
///
/// Nunca faz panic: banco ausente vira [`StorageError::DatabaseMissing`],
/// arquivo corrompido vira [`StorageError::Corrupt`].
pub fn inspect_integrity(path: impl AsRef<Path>) -> Result<IntegrityReport, StorageError> {
    let path = path.as_ref();
    crate::path::ensure_database_file(path)?;
    let conn = open_read_only(path)?;

    let quick_check =
        run_check(&conn, QUICK_CHECK_SQL).map_err(|err| map_check_error(path, err))?;
    let integrity_check =
        run_check(&conn, INTEGRITY_CHECK_SQL).map_err(|err| map_check_error(path, err))?;
    let user_version = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;

    Ok(IntegrityReport {
        quick_check,
        integrity_check,
        user_version,
    })
}

/// Calcula o fingerprint de conteúdo de `path` (abertura READ-ONLY).
pub fn fingerprint(path: impl AsRef<Path>) -> Result<DatabaseFingerprint, StorageError> {
    let path = path.as_ref();
    crate::path::ensure_database_file(path)?;
    let conn = open_read_only(path)?;
    fingerprint_connection(&conn)
}

pub(crate) fn fingerprint_connection(
    conn: &Connection,
) -> Result<DatabaseFingerprint, StorageError> {
    let user_version = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let mut schema_hash = FNV_OFFSET_BASIS;
    {
        let mut stmt = conn.prepare(
            "SELECT type,name,tbl_name,COALESCE(sql,'') FROM sqlite_master \
             WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            for index in 0..4 {
                hash_value(&mut schema_hash, row.get_ref(index)?);
            }
            fnv(&mut schema_hash, &[0xfe]);
        }
    }

    let mut tables = BTreeMap::new();
    for table in table_names(conn)? {
        let mut hash = FNV_OFFSET_BASIS;
        let rows = {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {}", quote_ident(&table)))?;
            let mut rows = stmt.query([])?;
            let mut count = 0i64;
            while let Some(row) = rows.next()? {
                for index in 0..row.as_ref().column_count() {
                    hash_value(&mut hash, row.get_ref(index)?);
                }
                fnv(&mut hash, &[0xff]);
                count += 1;
            }
            count
        };
        tables.insert(table, TableFingerprint { rows, digest: hash });
    }

    Ok(DatabaseFingerprint {
        user_version,
        schema_digest: schema_hash,
        tables,
    })
}

/// Verifica um backup já gerado: integridade completa + manifesto.
///
/// Leitura pura (pode rodar no runtime). O manifesto inclui tamanho, checksum
/// FNV-1a, `user_version`, timestamp e contagem por tabela.
pub fn verify_backup(path: impl AsRef<Path>) -> Result<BackupReport, StorageError> {
    let path = path.as_ref();
    let integrity = inspect_integrity(path)?;
    if !check_ok(&integrity.quick_check) {
        return Err(StorageError::Backup {
            path: path.to_path_buf(),
            detail: format!("quick_check: {}", integrity.quick_check),
        });
    }
    if !check_ok(&integrity.integrity_check) {
        return Err(StorageError::Backup {
            path: path.to_path_buf(),
            detail: format!("integrity_check: {}", integrity.integrity_check),
        });
    }

    let conn = open_read_only(path)?;
    let mut tables = BTreeMap::new();
    for table in table_names(&conn)? {
        let count: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM {}", quote_ident(&table)),
            [],
            |row| row.get(0),
        )?;
        tables.insert(table, count);
    }

    let bytes = fs::metadata(path)
        .map_err(|source| StorageError::Io {
            path: path.to_path_buf(),
            source,
        })?
        .len();

    Ok(BackupReport {
        path: path.to_path_buf(),
        bytes,
        checksum: file_checksum(path)?,
        user_version: integrity.user_version,
        created_at_ms: now_ms(),
        quick_check: integrity.quick_check,
        integrity_check: integrity.integrity_check,
        tables,
        source_fingerprint: None,
    })
}

/// Gera um backup consistente com `VACUUM INTO` e o verifica.
///
/// Funciona com WAL pendente: a transação de leitura do `VACUUM INTO` enxerga
/// os frames commitados do WAL e o arquivo gerado é autocontido (sem `-wal`).
/// O destino precisa não existir. Exige `writer` no runtime ou feature de teste.
#[cfg(any(test, feature = "test-writable", feature = "writer"))]
pub fn backup_verified(
    source: &Connection,
    dest: impl AsRef<Path>,
) -> Result<BackupReport, StorageError> {
    let dest = dest.as_ref();
    if dest.exists() {
        return Err(StorageError::Backup {
            path: dest.to_path_buf(),
            detail: "destino já existe (VACUUM INTO exige arquivo novo)".to_owned(),
        });
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|source| StorageError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }

    // Consolida frames commitados antes da cópia. Se houver outro escritor
    // impedindo o checkpoint, aborta sem iniciar a migração.
    let (busy, _log_frames, _checkpointed_frames): (i64, i64, i64) =
        source.query_row("PRAGMA wal_checkpoint(FULL)", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
    if busy != 0 {
        return Err(StorageError::Backup {
            path: dest.to_path_buf(),
            detail: "checkpoint WAL ocupado; backup/migração cancelados".to_owned(),
        });
    }

    // Fingerprint e cópia usam a MESMA transação de leitura: em WAL, o leitor
    // mantém o snapshot enquanto o escritor concorrente segue commitando, e
    // o backup via API do SQLite copia exatamente esse snapshot (VACUUM INTO
    // não pode rodar dentro de transação e podia capturar um estado posterior).
    let source_fingerprint = {
        let tx = source.unchecked_transaction()?;
        let fingerprint = fingerprint_connection(source)?;
        let mut dest_conn = Connection::open_with_flags(
            dest,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        dest_conn.busy_timeout(Duration::from_millis(5_000))?;
        {
            let backup = rusqlite::backup::Backup::new(&tx, &mut dest_conn)?;
            backup.run_to_completion(64, Duration::from_millis(10), None)?;
        }
        // O backup copia o cabeçalho WAL da origem; converte a cópia para um
        // arquivo autocontido (sem `-wal`/`-shm`).
        dest_conn.query_row("PRAGMA journal_mode=DELETE", [], |row| {
            row.get::<_, String>(0)
        })?;
        drop(dest_conn);
        tx.commit()?;
        fingerprint
    };

    let mut report = verify_backup(dest)?;
    let backup_fingerprint = fingerprint(dest)?;
    if source_fingerprint != backup_fingerprint {
        return Err(StorageError::Backup {
            path: dest.to_path_buf(),
            detail: "fingerprint do backup difere da origem; backup preservado para inspeção e migração cancelada".to_owned(),
        });
    }
    report.source_fingerprint = Some(source_fingerprint);
    Ok(report)
}

/// Abre `db_path` para escrita seguindo a política de quarentena do Node.
///
/// Só teste/`test-writable`: pode mover arquivos e recriar o banco.
#[cfg(any(test, feature = "test-writable"))]
pub fn open_with_quarantine(
    db_path: impl AsRef<Path>,
    backups_dir: impl AsRef<Path>,
) -> Result<(Connection, QuarantineOutcome), StorageError> {
    let db_path = db_path.as_ref();
    let backups_dir = backups_dir.as_ref();
    let mut outcome = QuarantineOutcome::default();

    match try_open_checked(db_path) {
        Ok(conn) => return Ok((conn, outcome)),
        Err(err) if is_corruption(&err) => {}
        Err(err) => return Err(err),
    }

    let wal = sidecar(db_path, "-wal");
    let shm = sidecar(db_path, "-shm");
    if wal.exists() || shm.exists() {
        outcome.quarantined.extend(quarantine_files(
            backups_dir,
            &[wal.clone(), shm.clone()],
            "corrupted-wal",
        )?);
        match try_open_checked(db_path) {
            Ok(conn) => return Ok((conn, outcome)),
            Err(err) if is_corruption(&err) => {}
            Err(err) => return Err(err),
        }
    }

    outcome.quarantined.extend(quarantine_files(
        backups_dir,
        &[db_path.to_path_buf(), wal, shm],
        "corrupted-db",
    )?);
    let conn = try_open_checked(db_path)?;
    outcome.recreated = true;
    Ok((conn, outcome))
}

/// Abre uma conexão gravável de teste com os PRAGMAs do escritor Node.
#[cfg(any(test, feature = "test-writable"))]
pub fn open_writable(path: impl AsRef<Path>) -> Result<Connection, StorageError> {
    let path = path.as_ref();
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| map_open_error(path, err))?;
    conn.busy_timeout(Duration::from_millis(5_000))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; \
         PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=268435456; \
         PRAGMA journal_size_limit=67108864; PRAGMA wal_autocheckpoint=1000;",
    )
    .map_err(|err| map_open_error(path, err))?;
    Ok(conn)
}

// ------------------------------------------------------------------ internos

fn open_read_only(path: &Path) -> Result<Connection, StorageError> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| map_open_error(path, err))?;
    conn.busy_timeout(Duration::from_millis(5_000))?;
    Ok(conn)
}

fn run_check(conn: &Connection, sql: &str) -> rusqlite::Result<String> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut messages = Vec::new();
    for row in rows {
        messages.push(row?);
    }
    Ok(messages.join("; "))
}

fn check_ok(value: &str) -> bool {
    value.eq_ignore_ascii_case("ok")
}

fn map_open_error(path: &Path, err: rusqlite::Error) -> StorageError {
    if is_sqlite_corruption(&err) {
        StorageError::Corrupt {
            path: path.to_path_buf(),
            detail: err.to_string(),
        }
    } else {
        StorageError::Rusqlite(err)
    }
}

fn map_check_error(path: &Path, err: rusqlite::Error) -> StorageError {
    map_open_error(path, err)
}

#[cfg(any(test, feature = "test-writable"))]
fn is_corruption(err: &StorageError) -> bool {
    matches!(err, StorageError::Corrupt { .. })
}

/// Equivalente a `isSqliteCorruptionError` do Node: errcode 11/26 ou texto.
fn is_sqlite_corruption(err: &rusqlite::Error) -> bool {
    match err {
        rusqlite::Error::SqliteFailure(inner, message) => {
            if matches!(
                inner.code,
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
            ) {
                return true;
            }
            let text = format!(
                "{} {}",
                inner.extended_code,
                message.as_deref().unwrap_or("")
            )
            .to_lowercase();
            text.contains("malformed")
                || text.contains("not a database")
                || text.contains("sqlite_corrupt")
                || text.contains("sqlite_notadb")
        }
        _ => false,
    }
}

fn table_names(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut stmt = conn.prepare(
        "SELECT name FROM sqlite_master \
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut names = Vec::new();
    for row in rows {
        names.push(row?);
    }
    Ok(names)
}

fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn hash_value(hash: &mut u64, value: ValueRef<'_>) {
    match value {
        ValueRef::Null => fnv(hash, &[0]),
        ValueRef::Integer(number) => {
            fnv(hash, &[1]);
            fnv(hash, &number.to_le_bytes());
        }
        ValueRef::Real(number) => {
            fnv(hash, &[2]);
            fnv(hash, &number.to_bits().to_le_bytes());
        }
        ValueRef::Text(text) => {
            fnv(hash, &[3]);
            fnv(hash, &(text.len() as u64).to_le_bytes());
            fnv(hash, text);
        }
        ValueRef::Blob(blob) => {
            fnv(hash, &[4]);
            fnv(hash, &(blob.len() as u64).to_le_bytes());
            fnv(hash, blob);
        }
    }
}

fn fnv(hash: &mut u64, bytes: &[u8]) {
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

fn file_checksum(path: &Path) -> Result<u64, StorageError> {
    let mut file = fs::File::open(path).map_err(|source| StorageError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    let mut hash = FNV_OFFSET_BASIS;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|source| StorageError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        if read == 0 {
            break;
        }
        fnv(&mut hash, &buffer[..read]);
    }
    Ok(hash)
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

#[cfg(any(test, feature = "test-writable"))]
fn sidecar(db_path: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{suffix}", db_path.display()))
}

#[cfg(any(test, feature = "test-writable"))]
fn try_open_checked(db_path: &Path) -> Result<Connection, StorageError> {
    let conn = open_writable(db_path)?;
    let quick_check =
        run_check(&conn, QUICK_CHECK_SQL).map_err(|err| map_check_error(db_path, err))?;
    if !check_ok(&quick_check) {
        return Err(StorageError::Corrupt {
            path: db_path.to_path_buf(),
            detail: format!("quick_check: {quick_check}"),
        });
    }
    Ok(conn)
}

#[cfg(any(test, feature = "test-writable"))]
fn quarantine_files(
    backups_dir: &Path,
    paths: &[PathBuf],
    label: &str,
) -> Result<Vec<PathBuf>, StorageError> {
    fs::create_dir_all(backups_dir).map_err(|source| StorageError::Io {
        path: backups_dir.to_path_buf(),
        source,
    })?;

    quarantine_files_at(backups_dir, paths, label, now_ms())
}

#[cfg(any(test, feature = "test-writable"))]
fn quarantine_files_at(
    backups_dir: &Path,
    paths: &[PathBuf],
    label: &str,
    stamp: u128,
) -> Result<Vec<PathBuf>, StorageError> {
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for path in paths {
        if !path.exists() {
            continue;
        }
        let base = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("sqlite");
        let dest = backups_dir.join(format!("{label}-{stamp}-{base}"));
        if let Err(source) = fs::rename(path, &dest) {
            // Se um sidecar anterior já foi movido, tenta restaurá-lo antes
            // de devolver o erro. Assim não deixamos o banco original sem
            // um WAL/SHM que ainda possa conter transações commitadas.
            let mut restore_failures = Vec::new();
            for (original, quarantined) in moved.iter().rev() {
                if let Err(restore_error) = fs::rename(quarantined, original) {
                    restore_failures.push(format!(
                        "{} -> {}: {}",
                        quarantined.display(),
                        original.display(),
                        restore_error
                    ));
                }
            }

            if restore_failures.is_empty() {
                return Err(StorageError::Io {
                    path: path.to_path_buf(),
                    source,
                });
            }

            return Err(StorageError::Backup {
                path: path.to_path_buf(),
                detail: format!(
                    "falha ao mover para quarentena ({source}); não foi possível restaurar todos os arquivos já movidos: {}",
                    restore_failures.join("; ")
                ),
            });
        }
        moved.push((path.to_path_buf(), dest));
    }

    Ok(moved
        .into_iter()
        .map(|(_, quarantined)| quarantined)
        .collect())
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Barrier};
    use std::time::{Duration, Instant};

    use rusqlite::params;

    use super::{
        backup_verified, fingerprint, inspect_integrity, open_with_quarantine, open_writable,
        quarantine_files, quarantine_files_at, sidecar, verify_backup,
    };
    use crate::StorageError;

    /// Semeia na conexão dada (o WAL fica pendente até checkpoint/close).
    fn seed(conn: &rusqlite::Connection, rows: i64) {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS notas (\
               id INTEGER PRIMARY KEY, grupo INTEGER NOT NULL, texto TEXT NOT NULL);",
        )
        .unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..rows {
            tx.execute(
                "INSERT INTO notas (grupo, texto) VALUES (?1, ?2)",
                params![i % 5, format!("linha-{i}")],
            )
            .unwrap();
        }
        tx.commit().unwrap();
    }

    fn checkpoint(conn: &rusqlite::Connection) {
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .unwrap();
    }

    // ---------- G6: escritor morto deixando WAL/SHM ----------

    const WRITER_DB_ENV: &str = "CALMON_RECOVERY_WRITER_DB";
    const DEAD_WRITER_TEST: &str =
        "recovery::tests::escritor_morto_deixa_wal_e_recuperacao_le_dados_commitados";

    struct ChildGuard(std::process::Child);

    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn escritor_morto_deixa_wal_e_recuperacao_le_dados_commitados() {
        // Modo filho: escreve 25 linhas commitadas e fica vivo até o pai matar.
        if let Some(db) = std::env::var_os(WRITER_DB_ENV) {
            let path = PathBuf::from(db);
            let conn = open_writable(&path).unwrap();
            seed(&conn, 25);
            std::fs::write(marker(&path), b"ok").unwrap();
            loop {
                std::thread::sleep(Duration::from_secs(1));
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        // Cria o arquivo/schema antes de entregar ao filho.
        drop(open_writable(&db).unwrap());

        let mut child = ChildGuard(
            std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", DEAD_WRITER_TEST, "--nocapture"])
                .env(WRITER_DB_ENV, &db)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap(),
        );

        let deadline = Instant::now() + Duration::from_secs(30);
        while !marker(&db).exists() {
            assert!(Instant::now() < deadline, "filho não commitou a tempo");
            std::thread::sleep(Duration::from_millis(20));
        }

        // Kill sem close: o processo morre deixando WAL/SHM no disco.
        child.0.kill().unwrap();
        child.0.wait().unwrap();
        let wal = sidecar(&db, "-wal");
        assert!(
            std::fs::metadata(&wal).map(|m| m.len()).unwrap_or(0) > 0,
            "o cenário exige WAL pendente após o crash"
        );

        // Reabertura (SQLite recupera o WAL) + integridade + dados commitados.
        let conn = rusqlite::Connection::open(&db).unwrap();
        let quick: String = conn
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .unwrap();
        let integrity: String = conn
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .unwrap();
        assert!(quick.eq_ignore_ascii_case("ok"), "quick_check: {quick}");
        assert!(
            integrity.eq_ignore_ascii_case("ok"),
            "integrity_check: {integrity}"
        );
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM notas", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 25, "dados commitados antes do crash sumiram");
        checkpoint(&conn);
        assert_eq!(
            std::fs::metadata(&wal).map(|m| m.len()).unwrap_or(0),
            0,
            "checkpoint não zerou o WAL recuperado"
        );
    }

    fn marker(db: &Path) -> PathBuf {
        PathBuf::from(format!("{}.committed", db.display()))
    }

    // ---------- G6: arquivo corrompido / ausente / read-only ----------

    #[test]
    fn arquivo_corrompido_retorna_erro_tipado_sem_panic() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        std::fs::write(&db, b"isto nao e um banco SQLite").unwrap();

        let err = inspect_integrity(&db).unwrap_err();
        assert!(matches!(err, StorageError::Corrupt { .. }), "{err:?}");
    }

    #[test]
    fn banco_ausente_retorna_erro_claro() {
        let dir = tempfile::tempdir().unwrap();
        let err = inspect_integrity(dir.path().join("nao-existe.db")).unwrap_err();

        assert!(matches!(err, StorageError::DatabaseMissing(_)), "{err:?}");
        assert!(err.to_string().contains("não encontrado"));
    }

    #[test]
    fn quarentena_move_corrompido_e_recria_banco_limpo() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        let backups = dir.path().join("backups");
        {
            let conn = open_writable(&db).unwrap();
            seed(&conn, 3);
        }

        std::fs::write(&db, b"lixo").unwrap();

        let (conn, outcome) = open_with_quarantine(&db, &backups).unwrap();
        assert!(outcome.recreated, "banco corrompido deveria ser recriado");
        assert!(outcome
            .quarantined
            .iter()
            .any(|path| path.to_string_lossy().contains("corrupted-db")));
        assert!(outcome.quarantined.iter().all(|path| path.exists()));

        let quick: String = conn
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .unwrap();
        assert!(quick.eq_ignore_ascii_case("ok"));
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0, "banco recriado deveria estar vazio");
    }

    #[test]
    fn quarentena_de_sidecars_usa_nomeacao_equivalente_ao_node() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        let backups = dir.path().join("backups");
        std::fs::write(&db, b"lixo").unwrap();
        std::fs::write(sidecar(&db, "-wal"), b"wal invalido").unwrap();
        std::fs::write(sidecar(&db, "-shm"), b"shm invalido").unwrap();

        let moved = quarantine_files(
            &backups,
            &[sidecar(&db, "-wal"), sidecar(&db, "-shm")],
            "corrupted-wal",
        )
        .unwrap();

        assert_eq!(moved.len(), 2);
        assert!(!sidecar(&db, "-wal").exists());
        assert!(!sidecar(&db, "-shm").exists());
        assert!(moved.iter().all(|path| {
            path.starts_with(&backups)
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(|name| name.starts_with("corrupted-wal-"))
                    .unwrap_or(false)
        }));
    }

    #[test]
    fn falha_parcial_na_quarentena_tenta_restaurar_arquivos_ja_movidos() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        let wal = dir.path().join("brain.db-wal");
        let backups = dir.path().join("backups");
        std::fs::create_dir_all(&backups).unwrap();
        std::fs::write(&db, b"database").unwrap();
        std::fs::write(&wal, b"wal").unwrap();

        // Um diretório no destino força rename a falhar também no Windows e Unix.
        let blocked_destination = backups.join("corrupted-wal-123-brain.db-wal");
        std::fs::create_dir(&blocked_destination).unwrap();

        let err = quarantine_files_at(&backups, &[db.clone(), wal.clone()], "corrupted-wal", 123)
            .unwrap_err();

        assert!(matches!(err, StorageError::Io { .. }), "{err:?}");
        assert_eq!(std::fs::read(&db).unwrap(), b"database");
        assert_eq!(std::fs::read(&wal).unwrap(), b"wal");
        assert!(!backups.join("corrupted-wal-123-brain.db").exists());
    }

    #[test]
    fn falha_ao_criar_diretorio_de_quarentena_preserva_arquivo_original() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        let backups_not_directory = dir.path().join("backups");
        std::fs::write(&db, b"conteudo original").unwrap();
        std::fs::write(&backups_not_directory, b"impede criar diretorio").unwrap();

        let err = quarantine_files(
            &backups_not_directory,
            std::slice::from_ref(&db),
            "corrupted-db",
        )
        .unwrap_err();

        assert!(matches!(err, StorageError::Io { .. }), "{err:?}");
        assert_eq!(
            std::fs::read(&db).unwrap(),
            b"conteudo original",
            "falha na quarentena não pode apagar o banco original"
        );
    }

    #[test]
    fn abertura_read_only_nao_altera_arquivo() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        {
            let conn = open_writable(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT NOT NULL);\
                 INSERT INTO notas (texto) VALUES ('um'), ('dois');",
            )
            .unwrap();
            checkpoint(&conn);
        }
        let before = std::fs::read(&db).unwrap();

        let report = inspect_integrity(&db).unwrap();
        assert!(report.quick_check.eq_ignore_ascii_case("ok"));
        assert!(report.integrity_check.eq_ignore_ascii_case("ok"));
        let fp = fingerprint(&db).unwrap();
        assert_eq!(fp.tables["notas"].rows, 2);

        let after = std::fs::read(&db).unwrap();
        assert_eq!(before, after, "abertura READ-ONLY alterou o arquivo");
        // SQLite cria/anexa `-shm` (e um `-wal` vazio) para ler em WAL; isso é
        // estado auxiliar de leitura, nunca dado novo no banco.
        assert_eq!(
            std::fs::metadata(sidecar(&db, "-wal"))
                .map(|meta| meta.len())
                .unwrap_or(0),
            0,
            "abertura READ-ONLY escreveu frames no WAL"
        );
    }

    // ---------- G7: backup e verificação ----------

    #[test]
    fn backup_verificado_contem_mesmos_dados_e_nao_depende_de_wal() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        let dest = dir.path().join("backup.db");
        let conn = open_writable(&db).unwrap();
        seed(&conn, 10);
        // WAL pendente: nada foi checkpointado ainda.
        assert!(
            std::fs::metadata(sidecar(&db, "-wal"))
                .map(|m| m.len())
                .unwrap_or(0)
                > 0
        );

        let report = backup_verified(&conn, &dest).unwrap();
        assert!(report.quick_check.eq_ignore_ascii_case("ok"));
        assert!(report.integrity_check.eq_ignore_ascii_case("ok"));
        assert_eq!(report.tables["notas"], 10);
        assert_eq!(report.bytes, std::fs::metadata(&dest).unwrap().len());
        assert!(!sidecar(&dest, "-wal").exists(), "backup dependente de WAL");

        // Backup isolado (sem sidecars) abre e mantém os dados.
        let isolated_dir = dir.path().join("isolado");
        std::fs::create_dir_all(&isolated_dir).unwrap();
        let isolated = isolated_dir.join("backup.db");
        std::fs::copy(&dest, &isolated).unwrap();
        assert_eq!(fingerprint(&isolated).unwrap(), fingerprint(&dest).unwrap());

        // Depois de checkpointar a origem, os conteúdos coincidem.
        checkpoint(&conn);
        assert_eq!(fingerprint(&db).unwrap(), fingerprint(&dest).unwrap());

        // Manifesto: verificação de novo e recusa de destino existente.
        let again = verify_backup(&dest).unwrap();
        assert_eq!(again.tables["notas"], 10);
        let err = backup_verified(&conn, &dest).unwrap_err();
        assert!(matches!(err, StorageError::Backup { .. }), "{err:?}");
    }

    #[test]
    fn backup_apos_checkpoint_e_igual_ao_banco() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        let dest = dir.path().join("backup.db");
        let conn = open_writable(&db).unwrap();
        seed(&conn, 50);
        checkpoint(&conn);
        assert_eq!(
            std::fs::metadata(sidecar(&db, "-wal"))
                .map(|m| m.len())
                .unwrap_or(0),
            0
        );

        let report = backup_verified(&conn, &dest).unwrap();
        assert_eq!(report.tables["notas"], 50);
        assert_eq!(report.user_version, 0);
        assert_eq!(fingerprint(&db).unwrap(), fingerprint(&dest).unwrap());
    }

    #[test]
    fn backup_sob_escrita_concorrente_no_wal_e_consistente() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("brain.db");
        {
            let conn = open_writable(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE pares (\
                   id INTEGER PRIMARY KEY, grupo INTEGER NOT NULL, lado INTEGER NOT NULL);",
            )
            .unwrap();
            checkpoint(&conn);
        }

        let writer_path = db.clone();
        let barrier = Arc::new(Barrier::new(2));
        let writer_barrier = Arc::clone(&barrier);
        let writer = std::thread::spawn(move || {
            let conn = open_writable(&writer_path).unwrap();
            writer_barrier.wait();
            for grupo in 0..200 {
                conn.execute("BEGIN IMMEDIATE", []).unwrap();
                conn.execute(
                    "INSERT INTO pares (grupo, lado) VALUES (?1, 0)",
                    params![grupo],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO pares (grupo, lado) VALUES (?1, 1)",
                    params![grupo],
                )
                .unwrap();
                conn.execute("COMMIT", []).unwrap();
                std::thread::sleep(Duration::from_millis(1));
            }
            200
        });

        barrier.wait();
        let mut snapshots = Vec::new();
        for index in 0..3 {
            let dest = dir.path().join(format!("backup-{index}.db"));
            let reader = rusqlite::Connection::open(&db).unwrap();
            reader.busy_timeout(Duration::from_millis(5_000)).unwrap();
            let report = backup_verified(&reader, &dest).unwrap();
            assert!(report.integrity_check.eq_ignore_ascii_case("ok"));

            // Cada transação grava um par (lado 0 e 1): nenhum grupo parcial.
            let check = rusqlite::Connection::open_with_flags(
                &dest,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .unwrap();
            let partial: i64 = check
                .query_row(
                    "SELECT COUNT(*) FROM (\
                       SELECT grupo FROM pares GROUP BY grupo HAVING COUNT(*) != 2)",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(partial, 0, "backup capturou transação parcial");
            let even: i64 = check
                .query_row("SELECT COUNT(*) % 2 FROM pares", [], |row| row.get(0))
                .unwrap();
            assert_eq!(even, 0);
            snapshots.push(report.tables["pares"]);
        }

        assert_eq!(writer.join().unwrap(), 200);
        assert_eq!(snapshots.len(), 3);
        assert!(
            snapshots.iter().any(|&rows| rows < 400),
            "nenhum backup sobrepôs a escrita concorrente: {snapshots:?}"
        );
        assert!(snapshots.iter().all(|&rows| rows <= 400));
    }
}
