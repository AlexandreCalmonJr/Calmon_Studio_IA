//! Executor Rust da equivalência Node × Rust do domínio `chat` (Lote O).
//!
//! Abre a CÓPIA do banco com a feature de escrita de teste e executa as MESMAS
//! operações do repositório Node (`ChatRepository`), incluindo as 4 escritas
//! migradas (patch/delete/fork/branch). O runtime da Fase 4/5 continua
//! read-only; esta ferramenta nunca aponta para o banco real.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable --example chat-equivalence \
//!   -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::{map_tasks_list, ChatRepository, ChatSessionPatch};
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
    #[serde(rename = "listSessions")]
    ListSessions {
        owner: String,
        #[serde(default)]
        folder_id: Option<String>,
        #[serde(default)]
        project_id: Option<String>,
        #[serde(default)]
        pinned: bool,
    },
    #[serde(rename = "sessionDetail")]
    SessionDetail {
        #[serde(rename = "sessionId")]
        session_id: String,
        owner: String,
    },
    #[serde(rename = "search")]
    Search {
        owner: String,
        query: String,
        #[serde(default = "default_search_limit")]
        limit: i64,
    },
    #[serde(rename = "export")]
    Export {
        #[serde(rename = "sessionId")]
        session_id: String,
        owner: String,
    },
    #[serde(rename = "patch")]
    Patch {
        #[serde(rename = "sessionId")]
        session_id: String,
        owner: String,
        #[serde(default)]
        patch: Value,
    },
    #[serde(rename = "delete")]
    Delete {
        #[serde(rename = "sessionId")]
        session_id: String,
        owner: String,
    },
    #[serde(rename = "fork")]
    Fork {
        #[serde(rename = "sessionId")]
        session_id: String,
        owner: String,
        #[serde(rename = "upToMessageId", default)]
        up_to_message_id: Option<String>,
        #[serde(default)]
        title: Option<String>,
    },
    #[serde(rename = "branch")]
    Branch {
        #[serde(rename = "sessionId")]
        session_id: String,
        owner: String,
        #[serde(rename = "messageId")]
        message_id: String,
    },
    #[serde(rename = "mapTasks")]
    MapTasks { tasks: Vec<Value> },
}

fn default_search_limit() -> i64 {
    30
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListSessions { .. } => "listSessions",
        Op::SessionDetail { .. } => "sessionDetail",
        Op::Search { .. } => "search",
        Op::Export { .. } => "export",
        Op::Patch { .. } => "patch",
        Op::Delete { .. } => "delete",
        Op::Fork { .. } => "fork",
        Op::Branch { .. } => "branch",
        Op::MapTasks { .. } => "mapTasks",
    }
}

fn parse_patch(raw: &Value) -> ChatSessionPatch {
    let object = raw.as_object();
    ChatSessionPatch {
        title: object
            .and_then(|map| map.get("title"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        pinned: object
            .and_then(|map| map.get("pinned"))
            .and_then(Value::as_bool),
        folder_id: object.and_then(|map| map.get("folder_id")).map(|value| {
            value
                .as_str()
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
        }),
        studio_project_id: object
            .and_then(|map| map.get("studio_project_id"))
            .map(|value| {
                value
                    .as_str()
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned)
            }),
        settings: object
            .and_then(|map| map.get("settings"))
            .filter(|value| value.is_object())
            .cloned(),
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
        eprintln!("uso: chat-equivalence --db <copia.db> --ops <ops.json> --out <out.json>");
        std::process::exit(2);
    };

    let raw = std::fs::read_to_string(&ops_path).expect("ler ops.json");
    let file: OpsFile = serde_json::from_str(&raw).expect("parse ops.json");
    let repo = ChatRepository::writable(&db_path).expect("abrir cópia gravável");

    let mut results = Vec::with_capacity(file.ops.len());
    for op in &file.ops {
        let name = op_name(op);
        let outcome: Result<Value, calmon_storage::StorageError> = match op {
            Op::ListSessions {
                owner,
                folder_id,
                project_id,
                pinned,
            } => repo
                .list_chat_sessions_for_user(
                    owner,
                    folder_id.as_deref(),
                    project_id.as_deref(),
                    *pinned,
                )
                .map(|rows| {
                    Value::Array(calmon_storage::chat_session_list_response(&rows))
                }),
            Op::SessionDetail { session_id, owner } => repo
                .get_chat_session_for_user(session_id, owner)
                .map(|detail| match detail {
                    Some(detail) => detail.record.to_json(&detail.messages),
                    None => Value::Null,
                }),
            Op::Search {
                owner,
                query,
                limit,
            } => repo
                .search_chat_for_user(owner, query, *limit)
                .map(Value::Array),
            Op::Export { session_id, owner } => repo
                .export_session_markdown(session_id, owner)
                .map(|markdown| markdown.map_or(Value::Null, Value::String)),
            Op::Patch {
                session_id,
                owner,
                patch,
            } => repo
                .patch_chat_session_for_user(session_id, owner, &parse_patch(patch))
                .map(|updated| updated.unwrap_or(Value::Null)),
            Op::Delete { session_id, owner } => repo
                .delete_chat_session_for_user(session_id, owner)
                .map(Value::Bool),
            Op::Fork {
                session_id,
                owner,
                up_to_message_id,
                title,
            } => repo
                .fork_chat_session_for_user(
                    session_id,
                    owner,
                    up_to_message_id.as_deref(),
                    title.as_deref(),
                )
                .map(|forked| forked.unwrap_or(Value::Null)),
            Op::Branch {
                session_id,
                owner,
                message_id,
            } => repo
                .switch_message_branch_for_user(session_id, owner, message_id)
                .map(Value::Bool),
            Op::MapTasks { tasks } => Ok(Value::Array(map_tasks_list(tasks))),
        };
        match outcome {
            Ok(value) => results.push(json!({ "op": name, "ok": true, "result": value })),
            Err(error) => results.push(json!({
                "op": name,
                "ok": false,
                "error": { "kind": "sql", "message": error.to_string() },
            })),
        }
    }

    let out = json!({ "results": results });
    std::fs::write(&out_path, serde_json::to_string_pretty(&out).unwrap())
        .expect("gravar out.json");
}
