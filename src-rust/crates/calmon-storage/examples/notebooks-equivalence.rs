//! Executor Rust da equivalência Node × Rust do domínio `notebooks`.
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{ "user_id": "...", "ops": [...] }`, roda as
//! operações contra uma CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example notebooks-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::test_support::WritableDb;
use calmon_storage::{
    AddSourceInput, CreateDeliverableInput, CreateFolderInput, NotebooksRepository,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default = "default_user")]
    user_id: String,
    #[serde(default)]
    ops: Vec<Op>,
}

fn default_user() -> String {
    "ana".to_owned()
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
enum Op {
    #[serde(rename = "createFolder")]
    CreateFolder { input: CreateFolderInput },
    #[serde(rename = "deleteFolder")]
    DeleteFolder { folder_id: String },
    #[serde(rename = "addSource")]
    AddSource {
        folder_id: String,
        input: AddSourceInput,
    },
    #[serde(rename = "toggleSourceSelected")]
    ToggleSourceSelected {
        folder_id: String,
        source_id: String,
        selected: bool,
    },
    #[serde(rename = "deleteSource")]
    DeleteSource {
        folder_id: String,
        source_id: String,
    },
    #[serde(rename = "createDeliverable")]
    CreateDeliverable {
        folder_id: String,
        input: CreateDeliverableInput,
    },
    #[serde(rename = "listFolders")]
    ListFolders,
    #[serde(rename = "listSources")]
    ListSources { folder_id: String },
    #[serde(rename = "listDeliverables")]
    ListDeliverables { folder_id: String },
    #[serde(rename = "foreignKeyCheck")]
    ForeignKeyCheck,
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::CreateFolder { .. } => "createFolder",
        Op::DeleteFolder { .. } => "deleteFolder",
        Op::AddSource { .. } => "addSource",
        Op::ToggleSourceSelected { .. } => "toggleSourceSelected",
        Op::DeleteSource { .. } => "deleteSource",
        Op::CreateDeliverable { .. } => "createDeliverable",
        Op::ListFolders => "listFolders",
        Op::ListSources { .. } => "listSources",
        Op::ListDeliverables { .. } => "listDeliverables",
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

#[tokio::main]
async fn main() {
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
        eprintln!("uso: notebooks-equivalence --db <copia.db> --ops <ops.json> --out <out.json>");
        std::process::exit(2);
    };

    let raw = std::fs::read_to_string(&ops_path).expect("ler ops.json");
    let file: OpsFile = serde_json::from_str(&raw).expect("parse ops.json");

    let db = WritableDb::connect_for_test(&db_path)
        .await
        .expect("abrir banco de teste para escrita");
    let repo = NotebooksRepository::writable(db.path()).expect("abrir repositório de notebooks");

    let mut results = Vec::with_capacity(file.ops.len());
    for op in &file.ops {
        let name = op_name(op);
        match run_op(&repo, &file.user_id, op).await {
            Ok(value) => results.push(json!({ "op": name, "ok": true, "result": value })),
            Err(err) => {
                let message = err.to_string();
                results.push(json!({
                    "op": name,
                    "ok": false,
                    "error": { "kind": error_kind(&message), "message": message },
                }));
            }
        }
    }

    let out = json!({ "results": results });
    std::fs::write(&out_path, serde_json::to_string_pretty(&out).unwrap())
        .expect("gravar out.json");
    db.close().await;
}

async fn run_op(
    repo: &NotebooksRepository,
    user_id: &str,
    op: &Op,
) -> Result<Value, calmon_storage::StorageError> {
    Ok(match op {
        Op::CreateFolder { input } => serde_json::to_value(repo.create_folder(user_id, input)?)?,
        Op::DeleteFolder { folder_id } => json!(repo.delete_folder(user_id, folder_id)?),
        Op::AddSource { folder_id, input } => {
            serde_json::to_value(repo.add_source(user_id, folder_id, input)?)?
        }
        Op::ToggleSourceSelected {
            folder_id,
            source_id,
            selected,
        } => json!(repo.toggle_source_selected(user_id, folder_id, source_id, *selected)?),
        Op::DeleteSource {
            folder_id,
            source_id,
        } => json!(repo.delete_source(user_id, folder_id, source_id)?),
        Op::CreateDeliverable { folder_id, input } => {
            serde_json::to_value(repo.create_deliverable(user_id, folder_id, input)?)?
        }
        Op::ListFolders => serde_json::to_value(repo.list_folders(user_id)?)?,
        Op::ListSources { folder_id } => {
            serde_json::to_value(repo.list_sources(user_id, folder_id)?)?
        }
        Op::ListDeliverables { folder_id } => {
            serde_json::to_value(repo.list_deliverables(user_id, folder_id)?)?
        }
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
