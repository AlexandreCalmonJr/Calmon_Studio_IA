//! Executor Rust da equivalência Node × Rust do domínio `knowledge`.
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example knowledge-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::test_support::WritableDb;
use calmon_storage::{
    search_brain_memories, search_knowledge_documents, KnowledgeRepository, MemoryOwner,
    MemorySearchOptions,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default)]
    ops: Vec<Op>,
}

#[derive(Debug, Deserialize)]
struct Owner {
    username: String,
    display_name: String,
}

impl Owner {
    fn as_owner(&self) -> MemoryOwner<'_> {
        MemoryOwner {
            username: &self.username,
            display_name: &self.display_name,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
enum Op {
    #[serde(rename = "indexDocument")]
    IndexDocument { body: Value, now: String },
    #[serde(rename = "deleteDocument")]
    DeleteDocument { name: String, now: String },
    #[serde(rename = "createMemory")]
    CreateMemory {
        #[serde(default)]
        body: Value,
        owner: Owner,
        id: String,
        now: String,
    },
    #[serde(rename = "distillMemory")]
    DistillMemory {
        #[serde(default)]
        body: Value,
        owner: Owner,
        id: String,
        now: String,
    },
    #[serde(rename = "updateMemory")]
    UpdateMemory {
        id: String,
        actor: String,
        #[serde(default)]
        body: Value,
        now: String,
    },
    #[serde(rename = "deleteMemory")]
    DeleteMemory {
        id: String,
        actor: String,
        now: String,
    },
    #[serde(rename = "saveSettings")]
    SaveSettings { flags: Value, now: String },
    #[serde(rename = "listDocuments")]
    ListDocuments,
    #[serde(rename = "listMemories")]
    ListMemories,
    #[serde(rename = "listFlags")]
    ListFlags,
    #[serde(rename = "searchMemories")]
    SearchMemories {
        query: String,
        #[serde(default)]
        options: Value,
    },
    #[serde(rename = "searchKnowledge")]
    SearchKnowledge { query: String, limit: usize },
    #[serde(rename = "foreignKeyCheck")]
    ForeignKeyCheck,
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::IndexDocument { .. } => "indexDocument",
        Op::DeleteDocument { .. } => "deleteDocument",
        Op::CreateMemory { .. } => "createMemory",
        Op::DistillMemory { .. } => "distillMemory",
        Op::UpdateMemory { .. } => "updateMemory",
        Op::DeleteMemory { .. } => "deleteMemory",
        Op::SaveSettings { .. } => "saveSettings",
        Op::ListDocuments => "listDocuments",
        Op::ListMemories => "listMemories",
        Op::ListFlags => "listFlags",
        Op::SearchMemories { .. } => "searchMemories",
        Op::SearchKnowledge { .. } => "searchKnowledge",
        Op::ForeignKeyCheck => "foreignKeyCheck",
        Op::QuickCheck => "quickCheck",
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
        eprintln!("uso: knowledge-equivalence --db <copia.db> --ops <ops.json> --out <out.json>");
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
    let repo = KnowledgeRepository::writable(db.path()).expect("abrir repositório de knowledge");

    let mut results = Vec::with_capacity(file.ops.len());
    for op in &file.ops {
        let name = op_name(op);
        match run_op(&repo, op) {
            Ok(value) => results.push(json!({ "op": name, "ok": true, "result": value })),
            Err(error) => results.push(json!({
                "op": name,
                "ok": false,
                "error": { "kind": error_kind(&error), "message": error.to_string() },
            })),
        }
    }

    let out = json!({ "results": results });
    std::fs::write(&out_path, serde_json::to_string_pretty(&out).unwrap())
        .expect("gravar out.json");
    runtime.block_on(db.close());
}

fn error_kind(error: &EqError) -> &'static str {
    match error {
        EqError::Validation(_) => "validation",
        EqError::NotFound(_) => "not_found",
        EqError::Storage(err) => {
            let upper = err.to_string().to_ascii_uppercase();
            if upper.contains("FOREIGN KEY") {
                "fk"
            } else if upper.contains("UNIQUE") {
                "unique"
            } else {
                "sql"
            }
        }
    }
}

/// Erro do executor: os sentinelas reproduzem os 400/404 da rota Node.
enum EqError {
    Validation(String),
    NotFound(String),
    Storage(calmon_storage::StorageError),
}

impl From<calmon_storage::StorageError> for EqError {
    fn from(value: calmon_storage::StorageError) -> Self {
        Self::Storage(value)
    }
}

/// `String(body?.key || '').trim()` da rota.
fn body_trimmed(body: &Value, key: &str) -> String {
    match body.get(key) {
        Some(value) if calmon_storage::js_truthy(value) => {
            calmon_storage::js_string(value).trim().to_owned()
        }
        _ => String::new(),
    }
}

impl std::fmt::Display for EqError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Validation(message) | Self::NotFound(message) => formatter.write_str(message),
            Self::Storage(error) => write!(formatter, "{error}"),
        }
    }
}

fn run_op(repo: &KnowledgeRepository, op: &Op) -> Result<Value, EqError> {
    Ok(match op {
        Op::IndexDocument { body, now } => {
            let doc = repo.build_indexed_document(body, now);
            repo.index_document(&doc, now)?
        }
        Op::DeleteDocument { name, now } => {
            repo.delete_document(name, now)?;
            json!({ "deleted": true })
        }
        Op::CreateMemory {
            body,
            owner,
            id,
            now,
        } => {
            let title = body_trimmed(body, "title");
            let content = body_trimmed(body, "content");
            if title.is_empty() || content.is_empty() {
                return Err(EqError::Validation(
                    "Título e conteúdo são obrigatórios para salvar no Cérebro.".to_owned(),
                ));
            }
            let memory = repo.build_manual_memory(body, &owner.as_owner(), id, now);
            repo.create_memory(&memory, now)?;
            memory
        }
        Op::DistillMemory {
            body,
            owner,
            id,
            now,
        } => {
            let prompt = body_trimmed(body, "prompt");
            let answer = body_trimmed(body, "answer");
            if prompt.is_empty() && answer.is_empty() {
                return Err(EqError::Validation(
                    "Conteúdo insuficiente para destilar.".to_owned(),
                ));
            }
            let memory = repo.build_distilled_memory(body, &owner.as_owner(), id, now);
            repo.create_memory(&memory, now)?;
            memory
        }
        Op::UpdateMemory {
            id,
            actor,
            body,
            now,
        } => repo
            .update_memory(id, actor, body, now)?
            .ok_or_else(|| EqError::NotFound("Memória não encontrada.".to_owned()))?,
        Op::DeleteMemory { id, actor, now } => {
            if !repo.delete_memory(id, actor, now)? {
                return Err(EqError::NotFound("Memória não encontrada.".to_owned()));
            }
            json!({ "deleted": true })
        }
        Op::SaveSettings { flags, now } => {
            repo.save_settings(flags, now)?;
            Value::Null
        }
        Op::ListDocuments => Value::Array(repo.load_knowledge_docs()?),
        Op::ListMemories => Value::Array(repo.load_brain_memories()?),
        Op::ListFlags => repo.load_security_flags()?,
        Op::SearchMemories { query, options } => Value::Array(search_brain_memories(
            &repo.load_brain_memories()?,
            query,
            &MemorySearchOptions {
                layer: options
                    .get("layer")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                agent_role: options
                    .get("agentRole")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                username: options
                    .get("username")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                pinned_only: options
                    .get("pinnedOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                limit: options
                    .get("limit")
                    .and_then(Value::as_u64)
                    .map(|value| value as usize),
            },
        )),
        Op::SearchKnowledge { query, limit } => Value::Array(search_knowledge_documents(
            &repo.load_knowledge_docs()?,
            &query.to_lowercase(),
            *limit,
        )),
        Op::ForeignKeyCheck => {
            let mut stmt = repo
                .connection()
                .prepare("PRAGMA foreign_key_check")
                .map_err(calmon_storage::StorageError::from)?;
            let count = stmt
                .query_map([], |_| Ok(()))
                .map_err(calmon_storage::StorageError::from)?
                .count();
            json!(count)
        }
        Op::QuickCheck => {
            let result: String = repo
                .connection()
                .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
                .map_err(calmon_storage::StorageError::from)?;
            json!(result)
        }
    })
}
