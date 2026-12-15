//! Executor Rust da equivalência Node × Rust do domínio `voice` (Lote R).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example voice-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::{merge_push_config, VoiceRepository};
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
    #[serde(rename = "updatePushConfig")]
    UpdatePushConfig { current: Value, patch: Value },
    #[serde(rename = "revokeDevice")]
    RevokeDevice { id: String },
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::UpdatePushConfig { .. } => "updatePushConfig",
        Op::RevokeDevice { .. } => "revokeDevice",
        Op::QuickCheck => "quickCheck",
    }
}

fn run(repo: &VoiceRepository, op: &Op) -> Result<Value, String> {
    match op {
        Op::UpdatePushConfig { current, patch } => {
            let merged = merge_push_config(current, patch)
                .map_err(|err| format!("validation:{err}"))?;
            repo.save_push_config(&merged)
                .map_err(|err| format!("storage:{err}"))?;
            Ok(merged)
        }
        Op::RevokeDevice { id } => repo
            .revoke_paired_device(id)
            .map(Value::Bool)
            .map_err(|err| format!("storage:{err}")),
        Op::QuickCheck => repo
            .connection()
            .query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))
            .map(Value::String)
            .map_err(|err| format!("storage:{err}")),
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
    let repo = VoiceRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops.ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(serde_json::json!({
                "op": name,
                "ok": true,
                "result": result,
            })),
            Err(err) => {
                let kind = err.split(':').next().unwrap_or("storage");
                results.push(serde_json::json!({
                    "op": name,
                    "ok": false,
                    "error": { "kind": kind },
                }));
            }
        }
    }

    std::fs::write(
        out_file,
        serde_json::to_vec_pretty(&serde_json::json!({ "results": results }))?,
    )?;
    Ok(())
}
