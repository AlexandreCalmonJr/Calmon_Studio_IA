//! Executor Rust da equivalência Node × Rust do domínio `models`.
//!
//! A única leitura SQLite migrada é `GET /api/v1/models/vault` (metadados do
//! cofre, sem decifrar nada), então este exemplo NÃO precisa de escrita: abre a
//! CÓPIA do banco em modo READ-ONLY e imprime as linhas em JSON.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --example models-equivalence -- \
//!   --db <copia.db> --owner <username>
//! ```

use std::path::PathBuf;
use std::process::ExitCode;

use calmon_storage::ModelsRepository;
use serde_json::json;

fn main() -> ExitCode {
    let mut db: Option<PathBuf> = None;
    let mut owner = String::from("admin");
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--db" => db = args.next().map(PathBuf::from),
            "--owner" => owner = args.next().unwrap_or(owner),
            other => {
                eprintln!("argumento desconhecido: {other}");
                return ExitCode::from(2);
            }
        }
    }
    let Some(db) = db else {
        eprintln!("uso: models-equivalence --db <copia.db> [--owner <username>]");
        return ExitCode::from(2);
    };

    let repo = match ModelsRepository::read_only(&db) {
        Ok(repo) => repo,
        Err(err) => {
            eprintln!("falha ao abrir o banco: {err}");
            return ExitCode::from(2);
        }
    };
    let rows = match repo.list_provider_vault_keys(&owner) {
        Ok(rows) => rows,
        Err(err) => {
            eprintln!("falha ao consultar o cofre: {err}");
            return ExitCode::from(2);
        }
    };

    let payload: Vec<serde_json::Value> = rows
        .into_iter()
        .map(|row| {
            json!({
                "key_id": row.key_id,
                "owner_user_id": row.owner_user_id,
                "provider": row.provider,
                "label": row.label,
                "masked_key": row.masked_key,
                "base_url": row.base_url,
                "default_model": row.default_model,
                "is_active": row.is_active,
                "is_default": row.is_default,
                "last_tested_at": row.last_tested_at,
                "last_test_status": row.last_test_status,
                "last_test_message": row.last_test_message,
            })
        })
        .collect();

    println!("{}", serde_json::to_string(&payload).expect("serializa"));
    ExitCode::SUCCESS
}
