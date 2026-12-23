//! Leituras read-only do SQLite compartilhado para os domínios migrados.
//!
//! Os domínios de capacidades do control plane (governança, QA e
//! observabilidade) consultam o mesmo banco do Node em modo READ-ONLY, pela
//! [`ReadOnlyDb`]:
//!
//! - `app_state_snapshots` guarda os namespaces JSON (`approvals`,
//!   `agents_list`, `telemetry_records`, `hybrid_config`);
//! - `audit_logs` guarda a trilha relacional de auditoria.
//!
//! Banco, tabela ou namespace ausente vira lista vazia (o `safeJsonParse` +
//! default do Node), nunca erro de execução da capability.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use calmon_storage::{Param, ReadOnlyDb};
use serde_json::{json, Value};
use sqlx::Row;

use crate::control_plane::approvals::ApprovalStore;
use crate::control_plane::types::ApprovalRequest;

/// Namespace de aprovações em `app_state_snapshots`.
pub const APPROVALS_NAMESPACE: &str = "approvals";
/// Namespace do catálogo de agentes em `app_state_snapshots`.
pub const AGENTS_LIST_NAMESPACE: &str = "agents_list";
/// Namespace dos registros de telemetria em `app_state_snapshots`.
pub const TELEMETRY_RECORDS_NAMESPACE: &str = "telemetry_records";

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Lê e faz parse JSON de um namespace de `app_state_snapshots`.
///
/// `None` quando o banco, a tabela, o namespace ou o JSON não estão
/// disponíveis.
pub async fn load_namespace(db_path: &Path, namespace: &str) -> Option<Value> {
    if !db_path.is_file() {
        return None;
    }
    let db = ReadOnlyDb::connect(db_path).await.ok()?;
    let params = [Param::Text(namespace.to_owned())];
    let row = db
        .fetch_optional(
            "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
            &params,
        )
        .await
        .ok()??;
    let raw: String = row.try_get::<Option<String>, _>(0).ok().flatten()?;
    if raw.is_empty() {
        return None;
    }
    serde_json::from_str(&raw).ok()
}

/// Lê um namespace que deve ser um array JSON; qualquer outro formato vira
/// lista vazia.
pub async fn load_namespace_array(db_path: &Path, namespace: &str) -> Vec<Value> {
    match load_namespace(db_path, namespace).await {
        Some(Value::Array(items)) => items,
        _ => Vec::new(),
    }
}

/// Lê um campo texto de uma linha SQLite, tolerando `NULL` e tipos numéricos.
fn text_column(row: &sqlx::sqlite::SqliteRow, name: &str) -> String {
    if let Ok(Some(text)) = row.try_get::<Option<String>, _>(name) {
        return text;
    }
    if let Ok(Some(number)) = row.try_get::<Option<i64>, _>(name) {
        return number.to_string();
    }
    String::new()
}

/// Lê as entradas mais recentes de `audit_logs`, no formato do registro de
/// auditoria do control plane (`id`, `timestamp`, `actor`, `action`,
/// `resource`, `status`, `severity`, `details`).
///
/// Tabela ausente ou banco indisponível devolve lista vazia.
pub async fn load_audit_entries(db_path: &Path, limit: usize) -> Vec<Value> {
    if !db_path.is_file() {
        return Vec::new();
    }
    let Ok(db) = ReadOnlyDb::connect(db_path).await else {
        return Vec::new();
    };
    let params = [Param::Int(limit as i64)];
    let Ok(rows) = db
        .fetch_all(
            "SELECT id, action, actor, resource, detail, created_at \
             FROM audit_logs ORDER BY created_at DESC LIMIT ?1",
            &params,
        )
        .await
    else {
        return Vec::new();
    };
    rows.iter()
        .map(|row| {
            let action = text_column(row, "action");
            json!({
                "id": text_column(row, "id"),
                "timestamp": text_column(row, "created_at"),
                "actor": text_column(row, "actor"),
                "action": action,
                "resource": text_column(row, "resource"),
                "status": "recorded",
                "severity": "info",
                "details": text_column(row, "detail"),
            })
        })
        .collect()
}

/// Quantidade de agentes no namespace `agents_list`.
pub async fn load_agents_count(db_path: &Path) -> usize {
    load_namespace_array(db_path, AGENTS_LIST_NAMESPACE)
        .await
        .len()
}

/// Aprovações pendentes: primeiro as persistidas em `approvals` e depois as
/// do gateway em memória, sem duplicar por `id`.
pub async fn load_pending_approvals(
    db_path: &Path,
    approvals: &Arc<Mutex<ApprovalStore>>,
) -> Vec<Value> {
    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in load_namespace_array(db_path, APPROVALS_NAMESPACE).await {
        if item.get("status").and_then(Value::as_str) != Some("pending") {
            continue;
        }
        if let Some(id) = item.get("id").and_then(Value::as_str) {
            if !seen.insert(id.to_owned()) {
                continue;
            }
        }
        entries.push(item);
    }
    let pending: Vec<ApprovalRequest> = lock(approvals).pending().into_iter().cloned().collect();
    for approval in pending {
        if !seen.insert(approval.id.clone()) {
            continue;
        }
        entries.push(serde_json::to_value(approval).unwrap_or(Value::Null));
    }
    entries
}
