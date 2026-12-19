//! Executor Rust da equivalência Node × Rust do domínio `studios` (Lote L).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example studios-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::{
    CodingMessageInput, StudiosRepository, APPROVALS_NAMESPACE, MOCK_ENDPOINTS_NAMESPACE,
};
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
    #[serde(rename = "appendCodingMessage")]
    AppendCodingMessage {
        session_id: String,
        #[serde(default)]
        project_id: Option<String>,
        role: String,
        content: String,
        #[serde(default)]
        tool_calls: Option<Value>,
        #[serde(default)]
        tool_call_id: Option<String>,
        #[serde(default)]
        tool_name: Option<String>,
        now: String,
    },
    #[serde(rename = "listCodingMessages")]
    ListCodingMessages { session_id: String },
    #[serde(rename = "clearCodingMessages")]
    ClearCodingMessages { session_id: String },
    #[serde(rename = "createMockEndpoint")]
    CreateMockEndpoint { body: Value, now: String },
    #[serde(rename = "deleteMockEndpoint")]
    DeleteMockEndpoint { id: String, now: String },
    #[serde(rename = "loadMockEndpoints")]
    LoadMockEndpoints,
    #[serde(rename = "decideApproval")]
    DecideApproval {
        id: String,
        action: String,
        now: String,
    },
    #[serde(rename = "loadApprovals")]
    LoadApprovals,
    #[serde(rename = "listMcpServers")]
    ListMcpServers,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::AppendCodingMessage { .. } => "appendCodingMessage",
        Op::ListCodingMessages { .. } => "listCodingMessages",
        Op::ClearCodingMessages { .. } => "clearCodingMessages",
        Op::CreateMockEndpoint { .. } => "createMockEndpoint",
        Op::DeleteMockEndpoint { .. } => "deleteMockEndpoint",
        Op::LoadMockEndpoints => "loadMockEndpoints",
        Op::DecideApproval { .. } => "decideApproval",
        Op::LoadApprovals => "loadApprovals",
        Op::ListMcpServers => "listMcpServers",
    }
}

fn run(repo: &StudiosRepository, op: &Op) -> Result<Value, calmon_storage::StorageError> {
    match op {
        Op::AppendCodingMessage {
            session_id,
            project_id,
            role,
            content,
            tool_calls,
            tool_call_id,
            tool_name,
            now,
        } => repo.append_coding_message(
            &CodingMessageInput {
                session_id: session_id.clone(),
                project_id: project_id.clone(),
                role: role.clone(),
                content: content.clone(),
                tool_calls: tool_calls.clone(),
                tool_call_id: tool_call_id.clone(),
                tool_name: tool_name.clone(),
            },
            now,
        ),
        Op::ListCodingMessages { session_id } => {
            Ok(Value::Array(repo.list_coding_messages(session_id)?))
        }
        Op::ClearCodingMessages { session_id } => {
            Ok(json!(repo.clear_coding_messages(session_id)?))
        }
        Op::CreateMockEndpoint { body, now } => repo.create_mock_endpoint(body, now),
        Op::DeleteMockEndpoint { id, now } => {
            repo.delete_mock_endpoint(id, now)?;
            Ok(json!({ "deleted": true }))
        }
        Op::LoadMockEndpoints => Ok(repo
            .load_snapshot(MOCK_ENDPOINTS_NAMESPACE)?
            .unwrap_or(Value::Null)),
        Op::DecideApproval { id, action, now } => {
            repo.decide_approval(id, action, now)?;
            Ok(json!({ "status": action, "id": id }))
        }
        Op::LoadApprovals => Ok(repo
            .load_snapshot(APPROVALS_NAMESPACE)?
            .unwrap_or(Value::Null)),
        Op::ListMcpServers => Ok(Value::Array(repo.list_mcp_servers()?)),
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
    let repo = StudiosRepository::writable(&db)?;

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
