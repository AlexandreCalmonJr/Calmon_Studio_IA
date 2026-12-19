//! Equivalência Node × Rust do domínio `agents` (Lote N da Fase 4).
//!
//! Executa as consultas migradas contra uma CÓPIA read-only do banco:
//! `list_references`, `get_reference` e `list_history_messages`.
//!
//! Uso: `agents-equivalence --db <brain.db> --ops <ops.json> --out <out.json>`
//! (o contrato `scripts/contract/agents-equivalence.mjs` é quem chama).

use std::fs;

use calmon_storage::AgentsRepository;
use serde_json::{json, Value};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut db: Option<String> = None;
    let mut ops_file: Option<String> = None;
    let mut out_file: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--db" => {
                db = args.get(index + 1).cloned();
                index += 2;
            }
            "--ops" => {
                ops_file = args.get(index + 1).cloned();
                index += 2;
            }
            "--out" => {
                out_file = args.get(index + 1).cloned();
                index += 2;
            }
            _ => index += 1,
        }
    }
    let db = db.expect("--db é obrigatório");
    let ops_file = ops_file.expect("--ops é obrigatório");
    let out_file = out_file.expect("--out é obrigatório");

    let ops: Value = serde_json::from_str(&fs::read_to_string(&ops_file).expect("ops.json"))
        .expect("ops.json válido");
    let repo = AgentsRepository::read_only(&db).expect("banco de equivalência");
    let mut results: Vec<Value> = Vec::new();
    for op in ops["ops"].as_array().cloned().unwrap_or_default() {
        let name = op["op"].as_str().unwrap_or_default();
        let result = (|| -> Result<Value, calmon_storage::StorageError> {
            match name {
                "listReferences" => {
                    let owner = op["owner"].as_str().unwrap_or_default();
                    let role = op["role"].as_str().unwrap_or_default();
                    let refs = repo.list_references(owner, role)?;
                    Ok(Value::Array(
                        refs.iter().map(|r| r.summary_json()).collect(),
                    ))
                }
                "getReference" => {
                    let owner = op["owner"].as_str().unwrap_or_default();
                    let role = op["role"].as_str().unwrap_or_default();
                    let path = op["path"].as_str().unwrap_or_default();
                    Ok(repo
                        .get_reference(owner, role, path)?
                        .map(|r| r.full_json())
                        .unwrap_or(Value::Null))
                }
                "history" => {
                    let owner = op["owner"].as_str().unwrap_or_default();
                    let role = op["role"].as_str().unwrap_or_default();
                    let session = op["session"].as_str().unwrap_or("default");
                    Ok(Value::Array(
                        repo.list_history_messages(owner, role, session)?,
                    ))
                }
                other => Ok(json!({ "error": format!("operação desconhecida: {other}") })),
            }
        })();
        results.push(match result {
            Ok(value) => json!({ "op": name, "ok": true, "result": value }),
            Err(err) => json!({ "op": name, "ok": false, "error": { "message": err.to_string() } }),
        });
    }
    fs::write(
        &out_file,
        serde_json::to_string_pretty(&json!({ "results": results })).unwrap(),
    )
    .expect("out.json");
}
