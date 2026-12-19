//! Executor Rust da equivalência Node × Rust do domínio `integrations` (Lote U).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example integrations-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::{IntegrationsError, IntegrationsRepository};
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
    #[serde(rename = "updateConnector")]
    UpdateConnector {
        id: String,
        body: Value,
        now: String,
    },
    #[serde(rename = "createContextSet")]
    CreateContextSet {
        body: Value,
        now: String,
        id: String,
    },
    #[serde(rename = "updateContextSetAgents")]
    UpdateContextSetAgents {
        id: String,
        body: Value,
        now: String,
    },
    #[serde(rename = "deleteContextSet")]
    DeleteContextSet { id: String, now: String },
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::UpdateConnector { .. } => "updateConnector",
        Op::CreateContextSet { .. } => "createContextSet",
        Op::UpdateContextSetAgents { .. } => "updateContextSetAgents",
        Op::DeleteContextSet { .. } => "deleteContextSet",
        Op::QuickCheck => "quickCheck",
    }
}

fn run(repo: &IntegrationsRepository, op: &Op) -> Result<Value, IntegrationsError> {
    match op {
        Op::UpdateConnector { id, body, now } => {
            Ok(repo.update_connector(id, body, now)?.unwrap_or(Value::Null))
        }
        Op::CreateContextSet { body, now, id } => repo.create_context_set(body, now, Some(id)),
        Op::UpdateContextSetAgents { id, body, now } => Ok(repo
            .update_context_set_agents(id, body, now)?
            .unwrap_or(Value::Null)),
        Op::DeleteContextSet { id, now } => {
            repo.delete_context_set(id, now)?;
            Ok(Value::Null)
        }
        Op::QuickCheck => {
            let value: String = repo
                .connection()
                .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
                .map_err(calmon_storage::StorageError::Rusqlite)?;
            Ok(Value::String(value))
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
    let repo = IntegrationsRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(json!({ "op": name, "ok": true, "result": result })),
            Err(error) => {
                let kind = match error {
                    IntegrationsError::Validation(_) => "validation",
                    IntegrationsError::StateMissing(_) => "state_missing",
                    IntegrationsError::Storage(_) => "sql",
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
