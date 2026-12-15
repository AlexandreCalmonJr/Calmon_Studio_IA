//! Executor Rust da equivalência Node × Rust do domínio `workspace`.
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example workspace-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::test_support::WritableDb;
use calmon_storage::{WorkspaceError, WorkspaceRepository, WriteProjectFileInput};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default)]
    ops: Vec<Op>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
#[allow(non_snake_case)]
enum Op {
    #[serde(rename = "deleteProject")]
    DeleteProject { projectId: String },
    #[serde(rename = "addMemory")]
    AddMemory {
        projectId: String,
        #[serde(default)]
        body: Value,
        now: String,
        #[serde(default)]
        entryId: Option<String>,
    },
    #[serde(rename = "rollback")]
    Rollback { now: String },
    #[serde(rename = "dockerize")]
    Dockerize { projectId: String, now: String },
    #[serde(rename = "writeProjectFile")]
    WriteProjectFile {
        projectId: String,
        filePath: String,
        #[serde(default)]
        content: String,
        #[serde(default)]
        reason: String,
        #[serde(default = "default_agent")]
        agentName: String,
        #[serde(default)]
        vaultLocked: bool,
        now: String,
        #[serde(default)]
        checkpointId: Option<String>,
    },
    #[serde(rename = "listProjects")]
    ListProjects,
    #[serde(rename = "listFiles")]
    ListFiles,
    #[serde(rename = "listCheckpoints")]
    ListCheckpoints,
    #[serde(rename = "listMemories")]
    ListMemories,
    #[serde(rename = "foreignKeyCheck")]
    ForeignKeyCheck,
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn default_agent() -> String {
    "workspace".to_owned()
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::DeleteProject { .. } => "deleteProject",
        Op::AddMemory { .. } => "addMemory",
        Op::Rollback { .. } => "rollback",
        Op::Dockerize { .. } => "dockerize",
        Op::WriteProjectFile { .. } => "writeProjectFile",
        Op::ListProjects => "listProjects",
        Op::ListFiles => "listFiles",
        Op::ListCheckpoints => "listCheckpoints",
        Op::ListMemories => "listMemories",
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

/// Mesma categorização do espelho Node: 404 → `not_found`, 400/403 →
/// `validation` e falhas do SQLite pelo texto.
fn workspace_error_kind(error: &WorkspaceError) -> &'static str {
    match error {
        WorkspaceError::NotFound { .. } => "not_found",
        WorkspaceError::Forbidden { .. } | WorkspaceError::Invalid { .. } => "validation",
        WorkspaceError::Storage(err) => error_kind(&err.to_string()),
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
        eprintln!("uso: workspace-equivalence --db <copia.db> --ops <ops.json> --out <out.json>");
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
    let repo = WorkspaceRepository::writable(db.path()).expect("abrir repositório de workspace");

    let mut results = Vec::with_capacity(file.ops.len());
    for op in &file.ops {
        let name = op_name(op);
        match run_op(&repo, op) {
            Ok(value) => results.push(json!({ "op": name, "ok": true, "result": value })),
            Err(error) => results.push(json!({
                "op": name,
                "ok": false,
                "error": {
                    "kind": workspace_error_kind(&error),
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

fn run_op(repo: &WorkspaceRepository, op: &Op) -> Result<Value, WorkspaceError> {
    Ok(match op {
        Op::DeleteProject { projectId } => repo.delete_project(projectId)?,
        Op::AddMemory {
            projectId,
            body,
            now,
            entryId,
        } => repo.add_memory(projectId, body, now, entryId.as_deref())?,
        Op::Rollback { now } => repo.rollback(now)?,
        Op::Dockerize { projectId, now } => repo.dockerize(projectId, now)?,
        Op::WriteProjectFile {
            projectId,
            filePath,
            content,
            reason,
            agentName,
            vaultLocked,
            now,
            checkpointId,
        } => {
            // Mesmo default da rota Express: `reason || \`Atualização em ...\``.
            let reason = if reason.is_empty() {
                format!("Atualização em {filePath}")
            } else {
                reason.clone()
            };
            repo.write_project_file(WriteProjectFileInput {
                project_id: projectId,
                file_path: filePath,
                content,
                reason: &reason,
                agent_name: agentName,
                vault_locked: *vaultLocked,
                now,
                checkpoint_id: checkpointId.as_deref(),
            })?
        }
        Op::ListProjects => Value::Array(repo.load_projects()?),
        Op::ListFiles => Value::Array(repo.load_ide_files()?),
        Op::ListCheckpoints => Value::Array(repo.load_checkpoints()?),
        Op::ListMemories => Value::Array(
            repo.load_memories()?
                .into_iter()
                .map(|(key, value)| json!([key, value]))
                .collect(),
        ),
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
