//! Executor Rust da equivalência Node × Rust do domínio `brand-kits`.
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados; o script Node semeia a cópia, roda a
//! MESMA lista com o router de `brandKitsRouter.ts` e compara os dois lados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example brand-kits-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```
//!
//! Formato dos resultados (mesmo envelope dos demais examples):
//! `{"results": [{"op", "ok": true, "result"} | {"op", "ok": false, "error"}]}`.
//! - `error.kind = "validation"` → o router responderia 400 (nome vazio);
//! - `error.kind = "sql"` → falha de SQLite/JSON;
//! - `updateKit`/`exportKit` com id inexistente → `result: null` (404);
//! - `deleteKit` → booleano (`false` = 404 do router).
//!
//! Operações aceitas (campos do namespace `brand_kits`):
//! - `{"op": "listKits"}` → `GET /brand-kits`;
//! - `{"op": "createKit", "input": {...}}` → `POST /brand-kits`;
//! - `{"op": "updateKit", "id": "kit_...", "patch": {...}}` → `PUT`;
//! - `{"op": "deleteKit", "id": "kit_..."}` → `DELETE`;
//! - `{"op": "exportKit", "id": "kit_..."}` → `GET /brand-kits/:id/export`.

use std::path::PathBuf;

use calmon_storage::{BrandKitError, BrandKitsRepository, StorageError};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default)]
    ops: Vec<Op>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
enum Op {
    #[serde(rename = "listKits")]
    ListKits,
    #[serde(rename = "createKit")]
    CreateKit { input: Value },
    #[serde(rename = "updateKit")]
    UpdateKit { id: String, patch: Value },
    #[serde(rename = "deleteKit")]
    DeleteKit { id: String },
    #[serde(rename = "exportKit")]
    ExportKit { id: String },
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListKits => "listKits",
        Op::CreateKit { .. } => "createKit",
        Op::UpdateKit { .. } => "updateKit",
        Op::DeleteKit { .. } => "deleteKit",
        Op::ExportKit { .. } => "exportKit",
    }
}

/// Erro de operação: validação do router (400) ou falha de storage.
#[derive(Debug)]
enum OpError {
    Validation(String),
    Storage(StorageError),
}

impl From<StorageError> for OpError {
    fn from(error: StorageError) -> Self {
        Self::Storage(error)
    }
}

impl From<BrandKitError> for OpError {
    fn from(error: BrandKitError) -> Self {
        match error {
            BrandKitError::EmptyName => Self::Validation(error.to_string()),
            BrandKitError::Storage(error) => Self::Storage(error),
        }
    }
}

fn run(repo: &BrandKitsRepository, op: &Op) -> Result<Value, OpError> {
    match op {
        Op::ListKits => Ok(repo.list_kits()?),
        Op::CreateKit { input } => Ok(repo.create_kit(input)?),
        Op::UpdateKit { id, patch } => Ok(repo.update_kit(id, patch)?.unwrap_or(Value::Null)),
        Op::DeleteKit { id } => Ok(Value::Bool(repo.delete_kit(id)?)),
        Op::ExportKit { id } => Ok(repo.export_kit(id)?.unwrap_or(Value::Null)),
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let mut db: Option<PathBuf> = None;
    let mut ops_file: Option<PathBuf> = None;
    let mut out_file: Option<PathBuf> = None;
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--db" => db = args.next().map(PathBuf::from),
            "--ops" => ops_file = args.next().map(PathBuf::from),
            "--out" => out_file = args.next().map(PathBuf::from),
            other => return Err(format!("argumento desconhecido: {other}").into()),
        }
    }
    let db = db.ok_or("--db é obrigatório")?;
    let ops_file = ops_file.ok_or("--ops é obrigatório")?;
    let out_file = out_file.ok_or("--out é obrigatório")?;

    let OpsFile { ops } = serde_json::from_str(&std::fs::read_to_string(ops_file)?)?;
    let repo = BrandKitsRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(json!({ "op": name, "ok": true, "result": result })),
            Err(OpError::Validation(message)) => results.push(json!({
                "op": name,
                "ok": false,
                "error": { "kind": "validation", "message": message },
            })),
            Err(OpError::Storage(error)) => results.push(json!({
                "op": name,
                "ok": false,
                "error": { "kind": "sql", "message": error.to_string() },
            })),
        }
    }

    std::fs::write(
        out_file,
        serde_json::to_string_pretty(&json!({ "results": results }))?,
    )?;
    Ok(())
}
