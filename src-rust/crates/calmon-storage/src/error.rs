use std::io;
use std::path::PathBuf;

use thiserror::Error;

/// Erros do acesso somente leitura ao SQLite.
#[derive(Debug, Error)]
pub enum StorageError {
    /// O arquivo configurado não existe (ou não é um arquivo).
    #[error(
        "Banco SQLite não encontrado em {0}. Defina CALMON_SQLITE_PATH para o arquivo \
         ou SQLITE_DATA_DIR para o diretório que contém brain.db."
    )]
    DatabaseMissing(PathBuf),

    /// Caminho vazio ou que aponta para algo que não é arquivo.
    #[error("Caminho de banco SQLite inválido: {0}")]
    InvalidPath(String),

    /// Falha de I/O ao inspecionar o arquivo.
    #[error("Acesso ao banco SQLite falhou em {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },

    /// SQL rejeitado pela validação: o lado Rust só executa `SELECT`.
    #[error("Query rejeitada ({keyword}): o lado Rust só pode executar SELECT.")]
    WriteQueryRejected { keyword: String },

    /// Entrada de domínio inválida durante uma operação de escrita.
    #[error("Dados inválidos: {0}")]
    InvalidData(String),

    /// Erro devolvido pelo SQLx/SQLite.
    #[error("Falha ao consultar o SQLite: {0}")]
    Sqlx(#[from] sqlx::Error),

    /// Erro devolvido pelo driver síncrono local (rusqlite/SQLite).
    #[error("Falha ao consultar o SQLite: {0}")]
    Rusqlite(#[from] rusqlite::Error),

    /// Banco SQLite corrompido (detectado por abertura/`quick_check`).
    #[error("Banco SQLite corrompido em {path}: {detail}")]
    Corrupt { path: PathBuf, detail: String },

    /// Backup inválido: integridade falhou ou destino inadequado.
    #[error("Backup SQLite inválido em {path}: {detail}")]
    Backup { path: PathBuf, detail: String },

    /// JSON inválido ao ler/gravar `app_state_snapshots` ou serializar estado.
    #[error("JSON inválido no domínio skills: {0}")]
    Json(#[from] serde_json::Error),
}
