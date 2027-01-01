//! Capacidades de observabilidade e custo (ADR-017).
//!
//! Porte das quatro capabilities finais de
//! `server/control-plane/capabilities/liveMemory.ts`:
//!
//! - `metrics.read`: agregação das métricas do [`ToolGateway`] (mesmo buffer
//!   em memória que o gateway alimenta a cada invocação, limite de 2.000 e
//!   mais recente primeiro), com `pendingApprovals` vindas das aprovações
//!   pendentes;
//! - `trace.read`: execuções recentes filtradas por capacidade/sessão;
//! - `cost.read`: estimativa de tokens/custo a partir de `telemetry_records`
//!   do SQLite e orçamento de `hybrid_config` quando disponível (senão 0);
//! - `regression.read`: compara as duas últimas execuções de QA no estado
//!   compartilhado com o domínio `studio.qa`.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use calmon_storage::{js_number, js_truthy, json_number};
use serde_json::{json, Value};

use crate::control_plane::approvals::ApprovalStore;
use crate::control_plane::domains::persistence::{
    load_namespace, load_namespace_array, load_pending_approvals, lock, TELEMETRY_RECORDS_NAMESPACE,
};
use crate::control_plane::domains::qa::{regressions, QaState};
use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::observability::{read_trace, summarize_metrics};
use crate::control_plane::types::MetricRecord;

/// Namespaces candidatos para o `hybridConfig` persistido.
const HYBRID_CONFIG_NAMESPACES: [&str; 2] = ["hybrid_config", "hybridConfig"];

/// Limite de registros de telemetria considerados por `cost.read`.
pub const MAX_COST_RECORDS: usize = 500;

/// Arredonda como `Number(value.toFixed(digits))` para valores finitos.
pub(crate) fn round_to_digits(value: f64, digits: usize) -> f64 {
    if !value.is_finite() {
        return value;
    }
    calmon_storage::js_to_fixed(value, digits)
        .parse::<f64>()
        .unwrap_or(value)
}

/// `Number(value || 0)` para os campos numéricos da telemetria.
pub(crate) fn js_number_or_zero(value: Option<&Value>) -> f64 {
    match value {
        Some(value) if js_truthy(value) => js_number(value),
        _ => 0.0,
    }
}

/// Lê `max_budget_usd`/`current_spend_usd` do `hybridConfig` persistido, se
/// houver; ausente vira zero, como o default do Node.
async fn hybrid_budget(db_path: &Path) -> (f64, f64) {
    for namespace in HYBRID_CONFIG_NAMESPACES {
        if let Some(config) = load_namespace(db_path, namespace).await {
            let max_budget = js_number_or_zero(config.get("max_budget_usd"));
            let spend = js_number_or_zero(config.get("current_spend_usd"));
            return (max_budget, spend);
        }
    }
    (0.0, 0.0)
}

/// `readCostSummary` de `observability.ts`.
pub async fn read_cost_summary(db_path: &Path) -> Value {
    let rows = load_namespace_array(db_path, TELEMETRY_RECORDS_NAMESPACE).await;
    let mut tokens = 0.0_f64;
    let mut estimated_usd = 0.0_f64;
    let mut records = 0_usize;
    for row in rows.iter().take(MAX_COST_RECORDS) {
        records += 1;
        tokens += js_number_or_zero(row.get("prompt_tokens"))
            + js_number_or_zero(row.get("completion_tokens"));
        estimated_usd += js_number_or_zero(row.get("cost_usd"));
    }
    let (max_budget_usd, spend_usd) = hybrid_budget(db_path).await;
    let remaining_usd = (max_budget_usd - spend_usd).max(0.0);
    json!({
        "estimatedUsd": json_number(round_to_digits(estimated_usd, 6)),
        "tokens": json_number(tokens),
        "records": records,
        "maxBudgetUsd": json_number(max_budget_usd),
        "spendUsd": json_number(spend_usd),
        "remainingUsd": json_number(round_to_digits(remaining_usd, 6)),
    })
}

/// Filtro opcional com semântica de `filter?.campo` do Node (string vazia
/// não filtra).
fn optional_filter(input: &Value, key: &str) -> Option<String> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// `metrics.read`.
pub async fn metrics_read(
    metrics: &Arc<Mutex<Vec<MetricRecord>>>,
    approvals: &Arc<Mutex<ApprovalStore>>,
    db_path: &Path,
    input: &Value,
) -> Value {
    let rows = lock(metrics).clone();
    let pending = load_pending_approvals(db_path, approvals).await.len();
    let capability_id = optional_filter(input, "capability_id");
    let session_id = optional_filter(input, "session_id");
    let since = optional_filter(input, "since");
    summarize_metrics(
        &rows,
        pending,
        capability_id.as_deref(),
        session_id.as_deref(),
        since.as_deref(),
    )
}

/// `trace.read`.
pub fn trace_read(metrics: &Mutex<Vec<MetricRecord>>, input: &Value) -> Value {
    let rows = lock(metrics).clone();
    let capability_id = optional_filter(input, "capability_id");
    let session_id = optional_filter(input, "session_id");
    let limit = input.get("limit").and_then(Value::as_f64);
    Value::Array(read_trace(
        &rows,
        capability_id.as_deref(),
        session_id.as_deref(),
        limit,
    ))
}

/// `regression.read`: compara as duas últimas execuções de QA.
pub fn regression_read(qa: &Mutex<QaState>) -> Value {
    let qa = lock(qa);
    if qa.runs.len() < 2 {
        return json!({ "available": false, "regressions": [] });
    }
    let current = &qa.runs[0];
    let baseline = &qa.runs[1];
    json!({
        "available": true,
        "regressions": regressions(current, baseline),
    })
}

/// Registra os quatro handlers no gateway.
pub fn register(gateway: &mut ToolGateway, db_path: PathBuf, qa: Arc<Mutex<QaState>>) {
    let metrics = gateway.metrics_handle();
    let approvals = gateway.approvals_handle();

    let metrics_for_handler = metrics.clone();
    let approvals_for_handler = approvals.clone();
    let db = db_path.clone();
    gateway.register_handler(
        "metrics.read",
        Arc::new(move |input, _ctx| {
            let metrics = metrics_for_handler.clone();
            let approvals = approvals_for_handler.clone();
            let db = db.clone();
            Box::pin(async move { Ok(metrics_read(&metrics, &approvals, &db, &input).await) })
        }),
    );

    let metrics_for_trace = metrics;
    gateway.register_handler(
        "trace.read",
        Arc::new(move |input, _ctx| {
            let metrics = metrics_for_trace.clone();
            Box::pin(async move { Ok(trace_read(&metrics, &input)) })
        }),
    );

    let db = db_path;
    gateway.register_handler(
        "cost.read",
        Arc::new(move |_input, _ctx| {
            let db = db.clone();
            Box::pin(async move { Ok(read_cost_summary(&db).await) })
        }),
    );

    gateway.register_handler(
        "regression.read",
        Arc::new(move |_input, _ctx| {
            let qa = qa.clone();
            Box::pin(async move { Ok(regression_read(&qa)) })
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::creative;
    use crate::control_plane::domains::qa;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, TestDb};
    use crate::control_plane::types::ExecutionStatus;

    fn gateway_with_observability(db_path: PathBuf) -> (Arc<ToolGateway>, Arc<Mutex<QaState>>) {
        let mut gateway = new_gateway();
        let creative_state = creative::register(&mut gateway, None);
        let _design =
            crate::control_plane::domains::design::register(&mut gateway, Some(creative_state));
        let qa_state = qa::register(&mut gateway, db_path.clone());
        register(&mut gateway, db_path, qa_state.clone());
        (Arc::new(gateway), qa_state)
    }

    #[tokio::test]
    async fn metrics_e_trace_leem_o_mesmo_buffer_do_gateway() {
        let db = TestDb::new();
        db.save_namespace(
            "approvals",
            &json!([
                { "id": "apr_pend_1", "status": "pending", "title": "Pendente" },
                { "id": "apr_ok_2", "status": "approved", "title": "Aprovada" },
            ]),
        );
        let (gateway, _qa) = gateway_with_observability(db.path().to_path_buf());

        let generated = invoke_auto(
            &gateway,
            "studio.creative.generate_image",
            json!({ "prompt": "gato" }),
        )
        .await;
        assert_eq!(generated.status, ExecutionStatus::Executed);

        let metrics = invoke_auto(
            &gateway,
            "metrics.read",
            json!({ "capability_id": "studio.creative.generate_image" }),
        )
        .await;
        assert_eq!(
            metrics.status,
            ExecutionStatus::Executed,
            "{:?}",
            metrics.error
        );
        let output = metrics.output.unwrap();
        assert_eq!(output["total"], 1);
        assert_eq!(output["byStatus"]["executed"], 1);
        assert_eq!(output["byRisk"]["write"], 1);
        assert_eq!(output["failures"], 0);
        assert_eq!(output["pendingApprovals"], 1);
        assert_eq!(
            output["slowest"][0]["capabilityId"],
            "studio.creative.generate_image"
        );

        // Filtro que não casa: nada.
        let empty = invoke_auto(
            &gateway,
            "metrics.read",
            json!({ "capability_id": "studio.design.get_tokens" }),
        )
        .await;
        assert_eq!(empty.output.unwrap()["total"], 0);

        let trace = invoke_auto(
            &gateway,
            "trace.read",
            json!({ "capability_id": "studio.creative.generate_image", "limit": 1 }),
        )
        .await;
        assert_eq!(trace.status, ExecutionStatus::Executed);
        let rows = trace.output.unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["capabilityId"], "studio.creative.generate_image");
        assert_eq!(rows[0]["status"], "executed");

        let filtered = invoke_auto(
            &gateway,
            "trace.read",
            json!({ "capability_id": "studio.creative.generate_image", "session_id": "s1" }),
        )
        .await;
        assert!(filtered.output.unwrap().as_array().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cost_read_agrega_telemetria_e_orcamento() {
        let db = TestDb::new();
        db.save_namespace(
            "telemetry_records",
            &json!([
                { "prompt_tokens": 100, "completion_tokens": 50, "cost_usd": 0.0123 },
                { "prompt_tokens": "10", "completion_tokens": 5, "cost_usd": 0.5 },
            ]),
        );
        db.save_namespace(
            "hybrid_config",
            &json!({ "max_budget_usd": 25, "current_spend_usd": 5.42 }),
        );
        let (gateway, _qa) = gateway_with_observability(db.path().to_path_buf());
        let result = invoke_auto(&gateway, "cost.read", json!({})).await;
        assert_eq!(result.status, ExecutionStatus::Executed);
        let output = result.output.unwrap();
        assert_eq!(output["estimatedUsd"], json!(0.5123));
        assert_eq!(output["tokens"], json!(165));
        assert_eq!(output["records"], json!(2));
        assert_eq!(output["maxBudgetUsd"], json!(25));
        assert_eq!(output["spendUsd"], json!(5.42));
        assert_eq!(output["remainingUsd"], json!(19.58));
    }

    #[tokio::test]
    async fn cost_read_sem_dados_devolve_zeros() {
        let db = TestDb::new();
        let (gateway, _qa) = gateway_with_observability(db.path().to_path_buf());
        let result = invoke_auto(&gateway, "cost.read", json!({})).await;
        assert_eq!(result.status, ExecutionStatus::Executed);
        assert_eq!(
            result.output.unwrap(),
            json!({
                "estimatedUsd": 0,
                "tokens": 0,
                "records": 0,
                "maxBudgetUsd": 0,
                "spendUsd": 0,
                "remainingUsd": 0,
            })
        );
    }

    #[tokio::test]
    async fn regression_read_usa_o_estado_compartilhado_de_qa() {
        let db = TestDb::new();
        db.default_agents();
        let (gateway, _qa) = gateway_with_observability(db.path().to_path_buf());

        let first = invoke_auto(&gateway, "studio.qa.run_suite", json!({})).await;
        assert_eq!(first.output.as_ref().unwrap()["status"], "passed");
        let only_one = invoke_auto(&gateway, "regression.read", json!({})).await;
        assert_eq!(
            only_one.output.unwrap(),
            json!({ "available": false, "regressions": [] })
        );

        db.agents_list(json!([]));
        let second = invoke_auto(&gateway, "studio.qa.run_suite", json!({})).await;
        assert_eq!(second.output.as_ref().unwrap()["status"], "failed");

        let result = invoke_auto(&gateway, "regression.read", json!({})).await;
        assert_eq!(result.status, ExecutionStatus::Executed);
        let output = result.output.unwrap();
        assert_eq!(output["available"], true);
        let regressions = output["regressions"].as_array().unwrap();
        assert_eq!(regressions.len(), 1);
        assert_eq!(regressions[0]["name"], "agents_catalog_available");
        assert_eq!(regressions[0]["status"], "failed");
        assert_eq!(regressions[0]["detail"], "Catálogo de agentes vazio.");
    }
}
