//! Capacidades de Governança (ADR-017).
//!
//! Porte do namespace `studio.governance` de
//! `server/control-plane/capabilities/governance.ts`: `pending_approvals`,
//! `audit_query`, `autonomy_status` e `set_autonomy`.
//!
//! - `pending_approvals` lê as aprovações com `status == "pending"` do
//!   namespace `approvals` do SQLite e acrescenta as pendentes do gateway em
//!   memória, sem duplicar por `id`;
//! - `audit_query` lê a tabela relacional `audit_logs` (tabela ausente →
//!   lista vazia), respeitando `limit` (default 30, máximo 100);
//! - `autonomy_status`/`set_autonomy` usam os overrides compartilhados do
//!   [`ToolGateway`] (a mesma fonte que a política consulta).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::control_plane::approvals::ApprovalStore;
use crate::control_plane::domains::persistence::{
    load_audit_entries, load_pending_approvals, lock,
};
use crate::control_plane::gateway::{
    set_autonomy_override_value, CapabilityContext, ToolGateway, UndoRegistration,
};
use crate::control_plane::observability::{autonomy_name, detect_loops, recommend_autonomy};
use crate::control_plane::registry::CapabilityRegistry;
use crate::control_plane::types::{AutonomyLevel, MetricRecord};

/// Limite padrão de `studio.governance.audit_query`.
pub const AUDIT_DEFAULT_LIMIT: usize = 30;
/// Limite máximo de `studio.governance.audit_query`.
pub const AUDIT_MAX_LIMIT: usize = 100;

/// Janela e limiar de `detectLoops()` (defaults do Node).
pub const LOOP_WINDOW_MS: i64 = 60_000;
/// Execuções mínimas para detectar um loop.
pub const LOOP_THRESHOLD: usize = 12;
/// Execuções mínimas para recomendar autonomia (`recommendAutonomy`).
pub const AUTONOMY_MIN_EXECUTIONS: usize = 20;
/// Taxa máxima de falha para recomendar autonomia.
pub const AUTONOMY_MAX_FAILURE_RATE: f64 = 0.02;

/// Overrides no formato de `listAutonomyOverrides` do Node.
pub fn overrides_json(overrides: &[(String, AutonomyLevel)]) -> Vec<Value> {
    overrides
        .iter()
        .map(|(capability_id, level)| {
            json!({
                "capabilityId": capability_id,
                "override": autonomy_name(*level),
            })
        })
        .collect()
}

/// `studio.governance.audit_query`: `limit` normalizado (default 30, máx 100).
pub fn audit_limit(input: &Value) -> usize {
    input
        .get("limit")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .map(|value| value as usize)
        .unwrap_or(AUDIT_DEFAULT_LIMIT)
        .min(AUDIT_MAX_LIMIT)
}

/// `studio.governance.set_autonomy`: grava o override e agenda o undo.
pub fn set_autonomy(
    registry: &CapabilityRegistry,
    overrides: &Arc<Mutex<Vec<(String, AutonomyLevel)>>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let capability_id = input
        .get("capability_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if registry.get(&capability_id).is_none() {
        return Err("Capacidade não encontrada.".to_owned());
    }
    let override_level = match input.get("override").and_then(Value::as_str) {
        Some("autonomous") => AutonomyLevel::Autonomous,
        Some("ask_approval") => AutonomyLevel::AskApproval,
        _ => return Err("Override de autonomia inválido.".to_owned()),
    };
    let previous = {
        let mut list = lock(overrides);
        let previous = list
            .iter()
            .find(|(known, _)| known == &capability_id)
            .map(|(_, level)| *level);
        set_autonomy_override_value(&mut list, &capability_id, Some(override_level));
        previous
    };

    let undo_overrides = overrides.clone();
    let undo_capability = capability_id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Restaurar autonomia de {capability_id}"),
        Box::new(move || {
            let undo_overrides = undo_overrides.clone();
            let undo_capability = undo_capability.clone();
            Box::pin(async move {
                // Mesmo efeito do Node: sem override anterior, o undo não
                // remove o novo override.
                if let Some(previous) = previous {
                    let mut list = lock(&undo_overrides);
                    set_autonomy_override_value(&mut list, &undo_capability, Some(previous));
                }
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "capability_id": capability_id,
        "override": autonomy_name(override_level),
    }))
}

/// `studio.governance.autonomy_status`.
pub fn autonomy_status(
    overrides: &Mutex<Vec<(String, AutonomyLevel)>>,
    metrics: &Mutex<Vec<MetricRecord>>,
    now_ms: i64,
) -> Value {
    let overrides_snapshot = lock(overrides).clone();
    let metrics_snapshot = lock(metrics).clone();
    json!({
        "overrides": overrides_json(&overrides_snapshot),
        "recommendations": recommend_autonomy(
            &metrics_snapshot,
            &overrides_snapshot,
            AUTONOMY_MIN_EXECUTIONS,
            AUTONOMY_MAX_FAILURE_RATE,
        ),
        "loops": detect_loops(&metrics_snapshot, now_ms, LOOP_WINDOW_MS, LOOP_THRESHOLD),
    })
}

/// Registra os quatro handlers do namespace `studio.governance` no gateway.
pub fn register(gateway: &mut ToolGateway, db_path: PathBuf) {
    let registry = Arc::new(gateway.registry().clone());
    let approvals: Arc<Mutex<ApprovalStore>> = gateway.approvals_handle();
    let autonomy = gateway.autonomy_overrides_handle();
    let metrics = gateway.metrics_handle();

    let db = db_path.clone();
    let approvals_for_handler = approvals.clone();
    gateway.register_handler(
        "studio.governance.pending_approvals",
        Arc::new(move |_input, _ctx| {
            let db = db.clone();
            let approvals = approvals_for_handler.clone();
            Box::pin(async move {
                let entries = load_pending_approvals(&db, &approvals).await;
                Ok(json!({ "approvals": entries }))
            })
        }),
    );

    let db = db_path;
    gateway.register_handler(
        "studio.governance.audit_query",
        Arc::new(move |input, _ctx| {
            let db = db.clone();
            Box::pin(async move {
                let limit = audit_limit(&input);
                let entries = load_audit_entries(&db, limit).await;
                Ok(json!({ "entries": entries }))
            })
        }),
    );

    let autonomy_for_status = autonomy.clone();
    let metrics_for_status = metrics.clone();
    gateway.register_handler(
        "studio.governance.autonomy_status",
        Arc::new(move |_input, ctx| {
            let autonomy = autonomy_for_status.clone();
            let metrics = metrics_for_status.clone();
            Box::pin(async move { Ok(autonomy_status(&autonomy, &metrics, ctx.now_ms())) })
        }),
    );

    let overrides_for_set = autonomy;
    gateway.register_handler(
        "studio.governance.set_autonomy",
        Arc::new(move |input, ctx| {
            let overrides = overrides_for_set.clone();
            let registry = registry.clone();
            Box::pin(async move { set_autonomy(&registry, &overrides, &ctx, &input) })
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::creative;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, TestDb};
    use crate::control_plane::types::ExecutionStatus;

    #[tokio::test]
    async fn pendentes_mescla_sqlite_e_gateway_sem_duplicar() {
        let db = TestDb::new();
        db.save_namespace(
            "approvals",
            &json!([
                { "id": "apr_sql_1", "status": "pending", "title": "Pendente SQL", "capabilityId": "studio.creative.export" },
                { "id": "apr_sql_2", "status": "approved", "title": "Aprovada SQL", "capabilityId": "studio.creative.export" },
                { "id": "apr_sql_3", "status": "pending", "title": "Pendente SQL 2", "capabilityId": "studio.creative.export" },
            ]),
        );
        let mut gateway = new_gateway();
        creative::register(&mut gateway, None);
        register(&mut gateway, db.path().to_path_buf());
        let gateway = Arc::new(gateway);

        // Cria uma aprovação pendente no gateway (export é external).
        let generated = invoke_auto(
            &gateway,
            "studio.creative.generate_image",
            json!({ "prompt": "gato" }),
        )
        .await;
        let job_id = generated.output.unwrap()["job_id"].clone();
        let pending = gateway
            .invoke_capability(
                "studio.creative.export",
                Some(json!({ "job_id": job_id })),
                &crate::control_plane::domains::test_utils::admin_ctx(),
                None,
            )
            .await;
        assert_eq!(pending.status, ExecutionStatus::PendingApproval);
        let gateway_approval_id = pending.approval.as_ref().unwrap().id.clone();

        let listed = invoke_auto(&gateway, "studio.governance.pending_approvals", json!({})).await;
        assert_eq!(
            listed.status,
            ExecutionStatus::Executed,
            "{:?}",
            listed.error
        );
        let approvals = listed.output.unwrap()["approvals"]
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(approvals.len(), 3);
        assert_eq!(approvals[0]["id"], "apr_sql_1");
        assert_eq!(approvals[1]["id"], "apr_sql_3");
        assert_eq!(approvals[2]["id"], gateway_approval_id);
        assert_eq!(approvals[2]["status"], "pending");
    }

    #[tokio::test]
    async fn audit_query_le_tabela_e_respeita_limite() {
        let db = TestDb::new();
        db.seed_default_tables();
        db.execute_batch(
            "INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) VALUES
                ('aud_1', 'acao.um', 'ana', 'r1', 'det1', '2026-01-01T00:00:01.000Z'),
                ('aud_2', 'acao.dois', 'beto', 'r2', '', '2026-01-01T00:00:02.000Z'),
                ('aud_3', 'acao.tres', 'carla', 'r3', 'det3', '2026-01-01T00:00:03.000Z');",
        );
        let mut gateway = new_gateway();
        register(&mut gateway, db.path().to_path_buf());
        let gateway = Arc::new(gateway);

        let limited = invoke_auto(
            &gateway,
            "studio.governance.audit_query",
            json!({ "limit": 2 }),
        )
        .await;
        assert_eq!(limited.status, ExecutionStatus::Executed);
        let entries = limited.output.unwrap()["entries"]
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["id"], "aud_3");
        assert_eq!(entries[0]["timestamp"], "2026-01-01T00:00:03.000Z");
        assert_eq!(entries[0]["actor"], "carla");
        assert_eq!(entries[0]["action"], "acao.tres");
        assert_eq!(entries[0]["resource"], "r3");
        assert_eq!(entries[0]["status"], "recorded");
        assert_eq!(entries[0]["severity"], "info");
        assert_eq!(entries[0]["details"], "det3");
        assert_eq!(entries[1]["id"], "aud_2");

        let all = invoke_auto(&gateway, "studio.governance.audit_query", json!({})).await;
        assert_eq!(all.output.unwrap()["entries"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn audit_query_sem_tabela_devolve_lista_vazia() {
        let db = TestDb::new();
        let mut gateway = new_gateway();
        register(&mut gateway, db.path().to_path_buf());
        let gateway = Arc::new(gateway);
        let result = invoke_auto(&gateway, "studio.governance.audit_query", json!({})).await;
        assert_eq!(result.status, ExecutionStatus::Executed);
        assert_eq!(result.output.unwrap(), json!({ "entries": [] }));
    }

    #[tokio::test]
    async fn autonomia_usa_overrides_do_gateway_e_desfaz() {
        let db = TestDb::new();
        let mut gateway = new_gateway();
        register(&mut gateway, db.path().to_path_buf());
        let gateway = Arc::new(gateway);

        let initial = invoke_auto(&gateway, "studio.governance.autonomy_status", json!({})).await;
        assert_eq!(initial.status, ExecutionStatus::Executed);
        let output = initial.output.unwrap();
        assert_eq!(output["overrides"], json!([]));
        assert!(output["recommendations"].is_array());
        assert!(output["loops"].is_array());

        let changed = invoke_auto(
            &gateway,
            "studio.governance.set_autonomy",
            json!({ "capability_id": "studio.design.apply_tokens", "override": "autonomous" }),
        )
        .await;
        assert_eq!(
            changed.status,
            ExecutionStatus::Executed,
            "{:?}",
            changed.error
        );
        assert_eq!(
            changed.output.unwrap(),
            json!({ "capability_id": "studio.design.apply_tokens", "override": "autonomous" })
        );
        assert_eq!(
            gateway.autonomy_override("studio.design.apply_tokens"),
            Some(AutonomyLevel::Autonomous)
        );
        let status = invoke_auto(&gateway, "studio.governance.autonomy_status", json!({})).await;
        assert_eq!(
            status.output.unwrap()["overrides"],
            json!([{ "capabilityId": "studio.design.apply_tokens", "override": "autonomous" }])
        );

        // Sem override anterior, o undo do Node não remove o novo override.
        let undo = gateway
            .perform_undo(changed.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert_eq!(
            gateway.autonomy_override("studio.design.apply_tokens"),
            Some(AutonomyLevel::Autonomous)
        );

        let downgraded = invoke_auto(
            &gateway,
            "studio.governance.set_autonomy",
            json!({ "capability_id": "studio.design.apply_tokens", "override": "ask_approval" }),
        )
        .await;
        assert_eq!(downgraded.status, ExecutionStatus::Executed);
        assert_eq!(
            gateway.autonomy_override("studio.design.apply_tokens"),
            Some(AutonomyLevel::AskApproval)
        );
        let undo = gateway
            .perform_undo(downgraded.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert_eq!(
            gateway.autonomy_override("studio.design.apply_tokens"),
            Some(AutonomyLevel::Autonomous)
        );

        let missing = invoke_auto(
            &gateway,
            "studio.governance.set_autonomy",
            json!({ "capability_id": "studio.nao_existe", "override": "autonomous" }),
        )
        .await;
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(missing.error.as_deref(), Some("Capacidade não encontrada."));
    }
}
