//! Executor Rust da equivalência Node × Rust do domínio `maestro` (Lote I).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example maestro-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::{build_excel_gen_ui_dashboard, maestro_playbooks, MaestroRepository};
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
    #[serde(rename = "storeCache")]
    StoreCache {
        user: String,
        question: String,
        answer: String,
        #[serde(default = "default_source")]
        source: String,
    },
    #[serde(rename = "queryCache")]
    QueryCache {
        user: String,
        question: String,
        #[serde(default = "default_threshold")]
        threshold: f64,
    },
    #[serde(rename = "enqueue")]
    Enqueue {
        user: String,
        #[serde(rename = "entityType")]
        entity_type: String,
        payload: Value,
    },
    #[serde(rename = "listQueue")]
    ListQueue {
        user: String,
        #[serde(default = "default_limit")]
        limit: i64,
        #[serde(default)]
        offset: i64,
    },
    #[serde(rename = "markSynced")]
    MarkSynced { user: String, ids: Vec<String> },
    #[serde(rename = "markSyncedAll")]
    MarkSyncedAll { user: String },
    #[serde(rename = "excelDashboard")]
    ExcelDashboard {
        title: String,
        rows: Vec<Value>,
        #[serde(rename = "labelKey")]
        label_key: String,
        #[serde(rename = "valueKey")]
        value_key: String,
    },
    #[serde(rename = "playbooks")]
    Playbooks,
}

fn default_source() -> String {
    "Cérebro Local".to_owned()
}

fn default_threshold() -> f64 {
    0.42
}

fn default_limit() -> i64 {
    100
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::StoreCache { .. } => "storeCache",
        Op::QueryCache { .. } => "queryCache",
        Op::Enqueue { .. } => "enqueue",
        Op::ListQueue { .. } => "listQueue",
        Op::MarkSynced { .. } => "markSynced",
        Op::MarkSyncedAll { .. } => "markSyncedAll",
        Op::ExcelDashboard { .. } => "excelDashboard",
        Op::Playbooks => "playbooks",
    }
}

fn run(repo: &MaestroRepository, op: &Op) -> Result<Value, calmon_storage::StorageError> {
    match op {
        Op::StoreCache {
            user,
            question,
            answer,
            source,
        } => {
            repo.store_semantic_cache(user, question, answer, source)?;
            // O Express responde `{stored:true}`; o id determinístico é
            // comparado no dump do banco.
            Ok(Value::Null)
        }
        Op::QueryCache {
            user,
            question,
            threshold,
        } => Ok(repo
            .query_semantic_cache(user, question, *threshold)?
            .map_or(Value::Null, |hit| hit.to_json())),
        Op::Enqueue {
            user,
            entity_type,
            payload,
        } => repo.enqueue_offline_action(user, entity_type, payload),
        Op::ListQueue {
            user,
            limit,
            offset,
        } => Ok(Value::Array(repo.list_pending_sync(user, *limit, *offset)?)),
        Op::MarkSynced { user, ids } => Ok(json!(repo.mark_synced(user, ids)?)),
        Op::MarkSyncedAll { user } => {
            let ids: Vec<String> = repo
                .list_pending_sync(user, 500, 0)?
                .iter()
                .filter_map(|item| item.get("id").and_then(Value::as_str).map(str::to_owned))
                .collect();
            Ok(json!(repo.mark_synced(user, &ids)?))
        }
        Op::ExcelDashboard {
            title,
            rows,
            label_key,
            value_key,
        } => Ok(build_excel_gen_ui_dashboard(
            title, rows, label_key, value_key,
        )),
        Op::Playbooks => Ok(maestro_playbooks()),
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
    let repo = MaestroRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(json!({ "op": name, "ok": true, "result": result })),
            Err(error) => {
                results.push(json!({
                    "op": name,
                    "ok": false,
                    "error": { "kind": "sql", "message": error.to_string() },
                }));
            }
        }
    }

    std::fs::write(
        out_file,
        serde_json::to_string_pretty(&json!({ "results": results }))?,
    )?;
    Ok(())
}
