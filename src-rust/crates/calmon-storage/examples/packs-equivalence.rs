//! Executor Rust da equivalência Node × Rust do domínio `packs` (Lote H).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example packs-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::{build_packs_response_payload, official_pack_ids, PacksRepository};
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
    #[serde(rename = "listAdminPacks")]
    ListAdminPacks,
    #[serde(rename = "upsertCustomPack")]
    UpsertCustomPack {
        input: Value,
        created_by: String,
        now: String,
        generated_id: String,
    },
    #[serde(rename = "deleteCustomPack")]
    DeleteCustomPack {
        pack_id: String,
        actor: String,
        now: String,
    },
    #[serde(rename = "buildPayload")]
    BuildPayload { owner: String, now: String },
    #[serde(rename = "quickCheck")]
    QuickCheck,
    #[serde(rename = "foreignKeyCheck")]
    ForeignKeyCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListAdminPacks => "listAdminPacks",
        Op::UpsertCustomPack { .. } => "upsertCustomPack",
        Op::DeleteCustomPack { .. } => "deleteCustomPack",
        Op::BuildPayload { .. } => "buildPayload",
        Op::QuickCheck => "quickCheck",
        Op::ForeignKeyCheck => "foreignKeyCheck",
    }
}

fn run(repo: &PacksRepository, op: &Op) -> Result<Value, calmon_storage::PackError> {
    match op {
        Op::ListAdminPacks => {
            let mut out = serde_json::Map::new();
            out.insert(
                "custom_packs".to_owned(),
                Value::Array(repo.list_custom_packs()?),
            );
            out.insert(
                "official_pack_ids".to_owned(),
                Value::Array(official_pack_ids().into_iter().map(Value::String).collect()),
            );
            Ok(Value::Object(out))
        }
        Op::UpsertCustomPack {
            input,
            created_by,
            now,
            generated_id,
        } => repo.upsert_custom_pack(created_by, input, now, generated_id),
        Op::DeleteCustomPack {
            pack_id,
            actor,
            now,
        } => Ok(Value::Bool(repo.delete_custom_pack(actor, pack_id, now)?)),
        Op::BuildPayload { owner, now } => Ok(build_packs_response_payload(repo, owner, now)?),
        Op::QuickCheck => {
            let value: String = repo
                .connection()
                .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
                .map_err(calmon_storage::StorageError::Rusqlite)?;
            Ok(Value::String(value))
        }
        Op::ForeignKeyCheck => {
            let mut stmt = repo
                .connection()
                .prepare("PRAGMA foreign_key_check")
                .map_err(calmon_storage::StorageError::Rusqlite)?;
            let mut rows = stmt
                .query([])
                .map_err(calmon_storage::StorageError::Rusqlite)?;
            let mut total = 0_usize;
            while rows
                .next()
                .map_err(calmon_storage::StorageError::Rusqlite)?
                .is_some()
            {
                total += 1;
            }
            Ok(json!(total))
        }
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
    let repo = PacksRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(json!({ "op": name, "ok": true, "result": result })),
            Err(error) => {
                let kind = match error {
                    calmon_storage::PackError::Message(_) => "validation",
                    calmon_storage::PackError::Storage(_) => "sql",
                };
                results.push(json!({ "op": name, "ok": false, "error": { "kind": kind } }));
            }
        }
    }

    std::fs::write(
        out_file,
        serde_json::to_string_pretty(&json!({ "results": results }))?,
    )?;
    Ok(())
}
