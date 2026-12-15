//! Executor Rust da equivalência Node × Rust do domínio `sync` (Lote J).
//!
//! Abre a CÓPIA do banco em modo READ-ONLY e roda as mesmas consultas de
//! `listChatSessionsForUser`/`getChatSessionMessagesRelational` usadas pelo
//! `GET /api/v1/sync/delta`. Nenhuma escrita: o runtime da Fase 4 continua
//! somente leitura.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --example sync-equivalence \
//!   -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::SyncRepository;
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
    ListSessions { owner: String, limit: i64 },
    #[serde(rename = "messages")]
    Messages {
        #[serde(rename = "sessionId")]
        session_id: String,
        limit: i64,
    },
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListSessions { .. } => "listSessions",
        Op::Messages { .. } => "messages",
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
        eprintln!("uso: sync-equivalence --db <copia.db> --ops <ops.json> --out <out.json>");
        std::process::exit(2);
    };

    let raw = std::fs::read_to_string(&ops_path).expect("ler ops.json");
    let file: OpsFile = serde_json::from_str(&raw).expect("parse ops.json");
    let repo = SyncRepository::read_only(&db_path).expect("abrir banco read-only");

    let mut results = Vec::with_capacity(file.ops.len());
    for op in &file.ops {
        let name = op_name(op);
        let outcome: Result<Value, calmon_storage::StorageError> = match op {
            Op::ListSessions { owner, limit } => repo
                .list_chat_sessions_for_user(owner, *limit)
                .map(|sessions| {
                    Value::Array(
                        sessions
                            .into_iter()
                            .map(|session| {
                                json!({
                                    "session_id": session.session_id,
                                    "title": session.title,
                                    "message_count": session.message_count,
                                    "last_message_preview": session.last_message_preview,
                                    "last_activity": session.last_activity,
                                })
                            })
                            .collect(),
                    )
                }),
            Op::Messages { session_id, limit } => repo
                .get_chat_session_messages_relational(session_id, *limit)
                .map(Value::Array),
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
