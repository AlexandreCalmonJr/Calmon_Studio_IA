//! Executor Rust da equivalência Node × Rust do domínio `security` (Lote P).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example security-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::SecurityRepository;
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default)]
    ops: Vec<Op>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
enum Op {
    #[serde(rename = "setNetworkIsolation")]
    SetNetworkIsolation {
        flags: Value,
        isolated: bool,
        now: String,
    },
    #[serde(rename = "applyPolicy")]
    ApplyPolicy {
        flags: Value,
        #[serde(rename = "projectId")]
        project_id: String,
        #[serde(rename = "templateId")]
        template_id: String,
        actor: String,
        now: String,
    },
    #[serde(rename = "updateMatrix")]
    UpdateMatrix {
        matrix: Value,
        #[serde(rename = "agentRole")]
        agent_role: String,
        body: Value,
        actor: String,
        now: String,
    },
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::SetNetworkIsolation { .. } => "setNetworkIsolation",
        Op::ApplyPolicy { .. } => "applyPolicy",
        Op::UpdateMatrix { .. } => "updateMatrix",
        Op::QuickCheck => "quickCheck",
    }
}

fn run(repo: &SecurityRepository, op: &Op) -> Result<Value, calmon_storage::StorageError> {
    match op {
        Op::SetNetworkIsolation {
            flags,
            isolated,
            now,
        } => repo.set_network_isolation(flags, *isolated, now),
        Op::ApplyPolicy {
            flags,
            project_id,
            template_id,
            actor,
            now,
        } => repo.apply_policy(flags, project_id, template_id, actor, now),
        Op::UpdateMatrix {
            matrix,
            agent_role,
            body,
            actor,
            now,
        } => repo
            .update_permission_matrix(matrix, agent_role, body, actor, now)
            .map(|rule| rule.unwrap_or(Value::Null)),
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

    let ops: OpsFile = serde_json::from_slice(&std::fs::read(ops_file)?)?;
    let repo = SecurityRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops.ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(serde_json::json!({
                "op": name,
                "ok": true,
                "result": result,
            })),
            Err(err) => results.push(serde_json::json!({
                "op": name,
                "ok": false,
                "error": err.to_string(),
            })),
        }
    }

    std::fs::write(
        out_file,
        serde_json::to_vec_pretty(&serde_json::json!({ "results": results }))?,
    )?;
    Ok(())
}
