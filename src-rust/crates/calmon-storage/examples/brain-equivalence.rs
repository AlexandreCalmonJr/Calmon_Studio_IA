//! Executor Rust da equivalência Node × Rust do domínio `brain` (Lote T).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example brain-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::{BrainError, BrainRepository};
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
    #[serde(rename = "listProfiles")]
    ListProfiles,
    #[serde(rename = "addProfile")]
    AddProfile { input: Value },
    #[serde(rename = "deleteProfile")]
    DeleteProfile { id: String },
    #[serde(rename = "updateIdentity")]
    UpdateIdentity { patch: Value },
    #[serde(rename = "listMcpServers")]
    ListMcpServers,
    #[serde(rename = "addMcpServer")]
    AddMcpServer { input: Value },
    #[serde(rename = "toggleMcpApproval")]
    ToggleMcpApproval { id: String, approved: bool },
    #[serde(rename = "deleteMcpServer")]
    DeleteMcpServer { id: String },
    #[serde(rename = "quickCheck")]
    QuickCheck,
    #[serde(rename = "foreignKeyCheck")]
    ForeignKeyCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListProfiles => "listProfiles",
        Op::AddProfile { .. } => "addProfile",
        Op::DeleteProfile { .. } => "deleteProfile",
        Op::UpdateIdentity { .. } => "updateIdentity",
        Op::ListMcpServers => "listMcpServers",
        Op::AddMcpServer { .. } => "addMcpServer",
        Op::ToggleMcpApproval { .. } => "toggleMcpApproval",
        Op::DeleteMcpServer { .. } => "deleteMcpServer",
        Op::QuickCheck => "quickCheck",
        Op::ForeignKeyCheck => "foreignKeyCheck",
    }
}

fn run(repo: &BrainRepository, op: &Op) -> Result<Value, BrainError> {
    match op {
        Op::ListProfiles => Ok(repo.list_brain_profiles()?),
        Op::AddProfile { input } => repo.add_brain_profile(input),
        Op::DeleteProfile { id } => repo.delete_brain_profile(id),
        Op::UpdateIdentity { patch } => repo.update_identity(patch),
        Op::ListMcpServers => Ok(repo.list_mcp_servers()?),
        Op::AddMcpServer { input } => {
            let created = repo.add_mcp_server(input)?;
            let servers = repo
                .list_mcp_servers()?
                .get("servers")
                .cloned()
                .unwrap_or(Value::Array(Vec::new()));
            Ok(json!({ "created": created, "servers": servers }))
        }
        Op::ToggleMcpApproval { id, approved } => {
            let server = repo.toggle_mcp_server_approval(id, *approved)?;
            let servers = repo
                .list_mcp_servers()?
                .get("servers")
                .cloned()
                .unwrap_or(Value::Array(Vec::new()));
            Ok(json!({ "server": server, "servers": servers }))
        }
        Op::DeleteMcpServer { id } => {
            repo.delete_mcp_server(id)?;
            Ok(Value::Null)
        }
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
    let repo = BrainRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(json!({ "op": name, "ok": true, "result": result })),
            Err(error) => {
                let kind = match error {
                    BrainError::Message(_) => "validation",
                    BrainError::Storage(_) => "sql",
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
