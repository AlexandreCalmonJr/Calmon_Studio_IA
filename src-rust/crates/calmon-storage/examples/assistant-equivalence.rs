//! Equivalência Node × Rust do domínio `assistant` (Fase 4/5, Lote S).
//!
//! Roda uma lista de operações (JSON) contra uma CÓPIA do banco e imprime os
//! resultados. O script `sqlite-assistant-equivalence.mjs` executa as mesmas
//! operações pelos módulos reais do Node e compara resultados + dump final.
//!
//! Uso: assistant-equivalence --db <brain.db> --ops <ops.json> --out <out.json>
//!
//! Só abre CÓPIAS temporárias, via feature `test-writable`; o runtime do
//! calmon-storage continua READ-ONLY.

use std::path::Path;

use calmon_storage::{AssistantRepository, RestoreOutcome, StorageError};
use serde_json::{json, Value};

fn main() {
    let mut db = None;
    let mut ops = None;
    let mut out = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--db" => db = args.next(),
            "--ops" => ops = args.next(),
            "--out" => out = args.next(),
            other => panic!("argumento desconhecido: {other}"),
        }
    }
    let db = db.expect("--db é obrigatório");
    let ops = ops.expect("--ops é obrigatório");
    let out = out.expect("--out é obrigatório");

    let repo = AssistantRepository::writable(Path::new(&db)).expect("abrir banco");
    let input: Value =
        serde_json::from_str(&std::fs::read_to_string(&ops).expect("ler ops")).expect("ops JSON");
    let operations = input
        .get("ops")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut results = Vec::new();
    for op in &operations {
        let name = op.get("op").and_then(Value::as_str).unwrap_or("");
        let result = run_op(&repo, name, op);
        match result {
            Ok(value) => results.push(json!({ "op": name, "ok": true, "result": value })),
            Err(error) => results.push(json!({
                "op": name,
                "ok": false,
                "error": { "kind": error_kind(&error) },
            })),
        }
    }

    let output = json!({ "results": results });
    std::fs::write(&out, serde_json::to_string_pretty(&output).unwrap()).expect("gravar saída");
}

fn error_kind(error: &StorageError) -> &'static str {
    match error {
        StorageError::DatabaseMissing(_) | StorageError::InvalidPath(_) => "missing",
        StorageError::WriteQueryRejected { .. } => "write_rejected",
        StorageError::Json(_) => "json",
        _ => "sql",
    }
}

fn text(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(Value::String(value)) => value.clone(),
        Some(value) if !value.is_null() => calmon_storage::js_string(value),
        _ => fallback.to_owned(),
    }
}

fn run_op(repo: &AssistantRepository, name: &str, op: &Value) -> Result<Value, StorageError> {
    let user = text(op.get("userId"), "admin");
    match name {
        "listSessions" => {
            let limit = op.get("limit").and_then(Value::as_i64).unwrap_or(30);
            Ok(Value::Array(repo.list_sessions(&user, limit)?))
        }
        "getSession" => {
            let session = text(op.get("sessionId"), "");
            let limit = op
                .get("messageLimit")
                .and_then(Value::as_i64)
                .unwrap_or(200);
            Ok(repo
                .get_session(&user, &session, limit)?
                .unwrap_or(Value::Null))
        }
        "deleteSession" => {
            let session = text(op.get("sessionId"), "");
            Ok(Value::Bool(repo.delete_session(&user, &session)?))
        }
        "getGovernance" => repo.get_governance(&user),
        "setGovernance" => repo.set_governance(
            &user,
            &text(op.get("autonomyLevel"), "semi_autonomous"),
            &text(op.get("privacyMode"), "hybrid_redacted"),
        ),
        "listMemories" => Ok(Value::Array(repo.list_memories(&user)?)),
        "clearMemories" => Ok(Value::from(repo.clear_memories(&user)?)),
        "listAudit" => {
            let limit = op.get("limit").and_then(Value::as_i64).unwrap_or(30);
            Ok(Value::Array(repo.list_privacy_audit(&user, limit)?))
        }
        "exportBackup" => repo.export_backup(&user),
        "restoreBackup" => {
            let snapshot = op.get("snapshot").cloned().unwrap_or(Value::Null);
            Ok(match repo.restore_backup(&user, &snapshot)? {
                RestoreOutcome::Restored { restored_count } => {
                    json!({ "ok": true, "restoredCount": restored_count })
                }
                RestoreOutcome::ShaMismatch => json!({
                    "ok": false,
                    "restoredCount": 0,
                    "reason": "Falha na verificação de integridade SHA-256 do backup."
                }),
                RestoreOutcome::InvalidPayload => {
                    json!({ "ok": false, "restoredCount": 0, "invalid": true })
                }
            })
        }
        "listOfflineQueue" => {
            let limit = op.get("limit").and_then(Value::as_i64).unwrap_or(100);
            let offset = op.get("offset").and_then(Value::as_i64).unwrap_or(0);
            Ok(Value::Array(repo.list_offline_queue(&user, limit, offset)?))
        }
        "enqueueOffline" => {
            let entity = text(op.get("entityType"), "nota");
            let payload = op.get("payload").cloned().unwrap_or_else(|| json!({}));
            repo.enqueue_offline_action(&user, &entity, &payload)
        }
        "markSynced" => {
            let ids: Vec<String> = op
                .get("ids")
                .and_then(Value::as_array)
                .map(|items| items.iter().map(calmon_storage::js_string).collect())
                .unwrap_or_default();
            Ok(Value::from(repo.mark_synced(&user, &ids)?))
        }
        "listNotifications" => {
            let status = text(op.get("status"), "unread");
            Ok(Value::Array(repo.list_notifications(&user, &status)?))
        }
        "ackNotification" => {
            let id = text(op.get("id"), "");
            Ok(Value::Bool(repo.ack_notification(&user, &id)?))
        }
        "ackAllNotifications" => Ok(Value::from(repo.ack_all_notifications(&user)?)),
        "listAutomations" => Ok(Value::Array(repo.list_automations(&user)?)),
        "listAutomationRuns" => Ok(Value::Array(repo.list_automation_runs(&user)?)),
        "listOutbox" => {
            let limit = op.get("limit").and_then(Value::as_i64).unwrap_or(20);
            Ok(Value::Array(repo.list_outbox(&user, limit)?))
        }
        "ackOutbox" => {
            let id = text(op.get("id"), "");
            let status = text(op.get("status"), "");
            Ok(Value::Bool(repo.ack_outbox_item(&user, &id, &status)?))
        }
        "decideAutomation" => {
            let id = text(op.get("id"), "");
            let decision = text(op.get("decision"), "rejected");
            let trigger = text(op.get("triggerType"), "cron");
            let rule = text(op.get("ruleText"), "");
            repo.decide_automation(&id, &decision, &trigger, &rule, &user)?;
            Ok(Value::Null)
        }
        other => panic!("operação desconhecida: {other}"),
    }
}
