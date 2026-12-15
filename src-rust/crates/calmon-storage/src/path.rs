use std::path::{Path, PathBuf};

use crate::StorageError;

/// Fallback relativo quando nenhuma variável de ambiente está definida.
pub const DEFAULT_DB_PATH: &str = "./.calmon-brain/brain.db";

/// Resolve o caminho do banco: `CALMON_SQLITE_PATH` vence,
/// depois `SQLITE_DATA_DIR/brain.db`, depois [`DEFAULT_DB_PATH`].
pub fn resolve_db_path(sqlite_path: Option<&str>, data_dir: Option<&str>) -> PathBuf {
    if let Some(path) = non_empty(sqlite_path) {
        return expand_home(path);
    }
    if let Some(dir) = non_empty(data_dir) {
        return expand_home(dir).join("brain.db");
    }
    PathBuf::from(DEFAULT_DB_PATH)
}

/// Lê as variáveis de ambiente do processo e resolve o caminho do banco.
pub fn database_path_from_env() -> PathBuf {
    let sqlite_path = std::env::var("CALMON_SQLITE_PATH").ok();
    let data_dir = std::env::var("SQLITE_DATA_DIR").ok();
    resolve_db_path(sqlite_path.as_deref(), data_dir.as_deref())
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

/// Expande `~` como o Node faz em `SQLITE_DATA_DIR`.
fn expand_home(raw: &str) -> PathBuf {
    let raw = raw.trim();
    if let Some(rest) = raw.strip_prefix('~') {
        let rest = rest.trim_start_matches(['/', '\\']);
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
        if let Some(home) = home {
            let home = PathBuf::from(home);
            return if rest.is_empty() {
                home
            } else {
                home.join(rest)
            };
        }
    }
    PathBuf::from(raw)
}

pub(crate) fn ensure_database_file(path: &Path) -> Result<(), StorageError> {
    if path.as_os_str().is_empty() {
        return Err(StorageError::InvalidPath("caminho vazio".to_owned()));
    }
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => Ok(()),
        Ok(_) => Err(StorageError::InvalidPath(format!(
            "{} não é um arquivo",
            path.display()
        ))),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            Err(StorageError::DatabaseMissing(path.to_path_buf()))
        }
        Err(err) => Err(StorageError::Io {
            path: path.to_path_buf(),
            source: err,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::resolve_db_path;
    use std::path::PathBuf;

    #[test]
    fn calmon_sqlite_path_tem_precedencia() {
        assert_eq!(
            resolve_db_path(Some("/dados/custom.db"), Some("/dados")),
            PathBuf::from("/dados/custom.db")
        );
    }

    #[test]
    fn sqlite_data_dir_aponta_para_brain_db() {
        assert_eq!(
            resolve_db_path(None, Some("/dados")),
            PathBuf::from("/dados").join("brain.db")
        );
    }

    #[test]
    fn fallback_e_o_diretorio_local() {
        assert_eq!(
            resolve_db_path(None, None),
            PathBuf::from("./.calmon-brain/brain.db")
        );
        assert_eq!(
            resolve_db_path(Some("  "), Some("")),
            PathBuf::from("./.calmon-brain/brain.db")
        );
    }
}
