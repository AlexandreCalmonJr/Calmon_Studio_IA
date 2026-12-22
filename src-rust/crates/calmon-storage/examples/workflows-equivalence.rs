//! Executor Rust da equivalência Node × Rust do domínio `workflows`.
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example workflows-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::test_support::WritableDb;
use calmon_storage::{WorkflowError, WorkflowsRepository};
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
    #[serde(rename = "createWorkflow")]
    CreateWorkflow {
        #[serde(default)]
        body: Value,
        #[serde(default)]
        id: Option<String>,
        now: String,
    },
    #[serde(rename = "generateWorkflow")]
    GenerateWorkflow {
        #[serde(default)]
        body: Value,
        #[serde(default)]
        id: Option<String>,
        now: String,
    },
    #[serde(rename = "updateWorkflow")]
    UpdateWorkflow {
        id: String,
        #[serde(default)]
        body: Value,
        now: String,
    },
    #[serde(rename = "deleteWorkflow")]
    DeleteWorkflow { id: String, now: String },
    /// Fim de `executeSavedWorkflow`: grava o run produzido pelo Node e as
    /// memórias criadas (o runtime do fluxo vive no `calmon-api`).
    #[serde(rename = "persistRun")]
    PersistRun {
        id: String,
        run: Value,
        #[serde(default)]
        memories: Vec<Value>,
        now: String,
    },
    #[serde(rename = "listWorkflows")]
    ListWorkflows,
    #[serde(rename = "listRuns")]
    ListRuns,
    #[serde(rename = "foreignKeyCheck")]
    ForeignKeyCheck,
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::CreateWorkflow { .. } => "createWorkflow",
        Op::GenerateWorkflow { .. } => "generateWorkflow",
        Op::UpdateWorkflow { .. } => "updateWorkflow",
        Op::DeleteWorkflow { .. } => "deleteWorkflow",
        Op::PersistRun { .. } => "persistRun",
        Op::ListWorkflows => "listWorkflows",
        Op::ListRuns => "listRuns",
        Op::ForeignKeyCheck => "foreignKeyCheck",
        Op::QuickCheck => "quickCheck",
    }
}

fn error_kind(message: &str) -> &'static str {
    let upper = message.to_ascii_uppercase();
    if upper.contains("FOREIGN KEY") {
        "fk"
    } else if upper.contains("UNIQUE") {
        "unique"
    } else {
        "sql"
    }
}

fn workflow_error_kind(error: &WorkflowError) -> &'static str {
    match error {
        WorkflowError::Validation(_) => "validation",
        WorkflowError::NotFound(_) => "not_found",
        WorkflowError::Storage(err) => error_kind(&err.to_string()),
    }
}

fn main() {
    let mut db_path: Option<PathBuf> = None;
    let mut ops_path: Option<PathBuf> = None;
    let mut out_path: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--db" => db_path = args.next().map(PathBuf::from),
            "--ops" => ops_path = args.next().map(PathBuf::from),
            "--out" => out_path = args.next().map(PathBuf::from),
            other => {
                eprintln!("argumento desconhecido: {other}");
                std::process::exit(2);
            }
        }
    }
    let (Some(db_path), Some(ops_path), Some(out_path)) = (db_path, ops_path, out_path) else {
        eprintln!("uso: workflows-equivalence --db <copia.db> --ops <ops.json> --out <out.json>");
        std::process::exit(2);
    };

    let raw = std::fs::read_to_string(&ops_path).expect("ler ops.json");
    let file: OpsFile = serde_json::from_str(&raw).expect("parse ops.json");

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime tokio");
    let db = runtime
        .block_on(WritableDb::connect_for_test(&db_path))
        .expect("abrir banco de teste para escrita");
    let repo = WorkflowsRepository::writable(db.path()).expect("abrir repositório de workflows");

    let mut results = Vec::with_capacity(file.ops.len());
    for op in &file.ops {
        let name = op_name(op);
        match run_op(&repo, op) {
            Ok(value) => results.push(json!({ "op": name, "ok": true, "result": value })),
            Err(error) => results.push(json!({
                "op": name,
                "ok": false,
                "error": {
                    "kind": workflow_error_kind(&error),
                    "message": error.to_string(),
                },
            })),
        }
    }

    let out = json!({ "results": results });
    std::fs::write(&out_path, serde_json::to_string_pretty(&out).unwrap())
        .expect("gravar out.json");
    runtime.block_on(db.close());
}

fn run_op(repo: &WorkflowsRepository, op: &Op) -> Result<Value, WorkflowError> {
    Ok(match op {
        Op::CreateWorkflow { body, id, now } => repo.create_workflow(body, now, id.as_deref())?,
        Op::GenerateWorkflow { body, id, now } => {
            repo.generate_workflow(body, now, id.as_deref())?
        }
        Op::UpdateWorkflow { id, body, now } => repo.update_workflow(id, body, now)?,
        Op::DeleteWorkflow { id, now } => {
            repo.delete_workflow(id, now)?;
            json!({ "deleted": true })
        }
        Op::PersistRun {
            id,
            run,
            memories,
            now,
        } => {
            repo.persist_run(id, run, memories, now)?;
            run.clone()
        }
        Op::ListWorkflows => Value::Array(repo.load_workflows()?),
        Op::ListRuns => Value::Array(repo.load_runs()?),
        Op::ForeignKeyCheck => {
            let mut stmt = repo.connection().prepare("PRAGMA foreign_key_check")?;
            let count = stmt.query_map([], |_| Ok(()))?.count();
            json!(count)
        }
        Op::QuickCheck => {
            let result: String =
                repo.connection()
                    .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
            json!(result)
        }
    })
}
