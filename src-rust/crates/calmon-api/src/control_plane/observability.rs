//! Agregações de métricas do control plane (fatia 3f do ADR-017).
//!
//! Porte de `summarizeMetrics`, `readTrace`, `detectLoops` e `recommendAutonomy`
//! de `server/control-plane/observability.ts` e `autonomyGovernor.ts`, agora
//! operando sobre as métricas do [`crate::control_plane::gateway::ToolGateway`]
//! (antes `controlPlaneState.metrics` + `serverState`).
//!
//! O orçamento de latência (`budgetMs`) é sempre ausente enquanto o manifesto
//! não exportar `latencyBudgetMs`; as contas de orçamento ficam portadas e
//! prontas para quando o campo existir.

use serde_json::{json, Map, Value};

use crate::control_plane::clock::parse_iso_ms;
use crate::control_plane::types::{AutonomyLevel, MetricRecord};

/// Percentil de uma lista já ordenada (`percentile` do Node).
fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let index = ((p / 100.0) * sorted.len() as f64).ceil() as isize - 1;
    let index = index.clamp(0, sorted.len() as isize - 1);
    sorted.get(index as usize).copied().unwrap_or(0.0)
}

/// Resumo das métricas (`summarizeMetrics`).
pub fn summarize_metrics(
    metrics: &[MetricRecord],
    pending_approvals: usize,
    capability_id: Option<&str>,
    session_id: Option<&str>,
    since: Option<&str>,
) -> Value {
    let since_ms = since.and_then(parse_iso_ms).unwrap_or(0);
    let rows = metrics
        .iter()
        .filter(|row| {
            if capability_id.is_some_and(|filter| row.capability_id != filter) {
                return false;
            }
            if session_id.is_some_and(|filter| row.session_id.as_deref() != Some(filter)) {
                return false;
            }
            if since_ms != 0 {
                if let Some(timestamp) = parse_iso_ms(&row.timestamp) {
                    if timestamp < since_ms {
                        return false;
                    }
                }
            }
            true
        })
        .collect::<Vec<_>>();

    let mut by_status = Map::new();
    let mut by_risk = Map::new();
    let mut durations = Vec::with_capacity(rows.len());
    let mut failures = 0_usize;
    let mut budget_checks = 0_usize;
    let mut budget_breaches_count = 0_usize;
    for row in &rows {
        let status = row.status.as_str();
        let count = by_status.get(status).and_then(Value::as_u64).unwrap_or(0);
        by_status.insert(status.to_owned(), json!(count + 1));
        let risk = row.risk.as_str();
        let count = by_risk.get(risk).and_then(Value::as_u64).unwrap_or(0);
        by_risk.insert(risk.to_owned(), json!(count + 1));
        durations.push(row.duration_ms as f64);
        if matches!(
            row.status,
            crate::control_plane::types::ExecutionStatus::Failed
                | crate::control_plane::types::ExecutionStatus::Denied
        ) {
            failures += 1;
        }
        if let Some(budget) = row.budget_ms.filter(|budget| *budget > 0) {
            budget_checks += 1;
            if row.budget_exceeded.unwrap_or(false) || row.duration_ms > budget {
                budget_breaches_count += 1;
            }
        }
    }
    durations.sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));

    let mut by_duration = rows.clone();
    by_duration.sort_by(|left, right| right.duration_ms.cmp(&left.duration_ms));
    let slowest = by_duration
        .iter()
        .take(5)
        .map(|row| {
            json!({
                "capabilityId": row.capability_id,
                "durationMs": row.duration_ms,
                "status": row.status.as_str(),
                "timestamp": row.timestamp,
            })
        })
        .collect::<Vec<_>>();

    let mut breaches = rows
        .iter()
        .filter(|row| {
            row.budget_ms.is_some_and(|budget| {
                budget > 0 && (row.budget_exceeded.unwrap_or(false) || row.duration_ms > budget)
            })
        })
        .cloned()
        .collect::<Vec<_>>();
    breaches.sort_by(|left, right| right.duration_ms.cmp(&left.duration_ms));
    let budget_breaches = breaches
        .iter()
        .take(5)
        .map(|row| {
            let budget = row.budget_ms.unwrap_or(0);
            json!({
                "capabilityId": row.capability_id,
                "durationMs": row.duration_ms,
                "budgetMs": budget,
                "overByMs": row.duration_ms.saturating_sub(budget),
                "timestamp": row.timestamp,
            })
        })
        .collect::<Vec<_>>();

    json!({
        "total": rows.len(),
        "byStatus": Value::Object(by_status),
        "byRisk": Value::Object(by_risk),
        "p50Ms": percentile(&durations, 50.0),
        "p95Ms": percentile(&durations, 95.0),
        "slowest": slowest,
        "failures": failures,
        "pendingApprovals": pending_approvals,
        "budgetExceeded": budget_breaches_count,
        "budgetCompliance": if budget_checks > 0 {
            let value = (budget_checks - budget_breaches_count) as f64 / budget_checks as f64;
            json!((value * 10_000.0).round() / 10_000.0)
        } else {
            json!(1)
        },
        "budgetBreaches": budget_breaches,
    })
}

/// Execuções recentes filtradas (`readTrace`).
pub fn read_trace(
    metrics: &[MetricRecord],
    capability_id: Option<&str>,
    session_id: Option<&str>,
    limit: Option<f64>,
) -> Vec<Value> {
    let limit = limit.unwrap_or(f64::NAN);
    let limit = if limit.is_finite() && limit != 0.0 {
        limit
    } else {
        20.0
    };
    let limit = limit.max(1.0).min(100.0).trunc() as usize;
    metrics
        .iter()
        .filter(|row| {
            !capability_id.is_some_and(|filter| row.capability_id != filter)
                && !session_id.is_some_and(|filter| row.session_id.as_deref() != Some(filter))
        })
        .take(limit)
        .map(|row| serde_json::to_value(row).unwrap_or(Value::Null))
        .collect()
}

/// Execuções repetidas no mesmo bucket (`detectLoops`).
pub fn detect_loops(
    metrics: &[MetricRecord],
    now_ms: i64,
    window_ms: i64,
    threshold: usize,
) -> Vec<Value> {
    let since = now_ms - window_ms;
    let mut buckets: Vec<(String, Value)> = Vec::new();
    for row in metrics {
        let Some(timestamp) = parse_iso_ms(&row.timestamp) else {
            continue;
        };
        if timestamp < since {
            continue;
        }
        if !matches!(
            row.status,
            crate::control_plane::types::ExecutionStatus::Executed
                | crate::control_plane::types::ExecutionStatus::Failed
        ) {
            continue;
        }
        let key = format!(
            "{}|{}|{}",
            row.session_id.as_deref().unwrap_or("no-session"),
            row.actor,
            row.capability_id
        );
        match buckets.iter_mut().find(|(known, _)| *known == key) {
            Some((_, entry)) => {
                let count = entry.get("count").and_then(Value::as_u64).unwrap_or(0);
                if let Some(object) = entry.as_object_mut() {
                    object.insert("count".to_owned(), json!(count + 1));
                }
            }
            None => {
                let mut entry = Map::new();
                entry.insert("count".to_owned(), json!(1));
                entry.insert("capabilityId".to_owned(), json!(row.capability_id));
                if let Some(session) = &row.session_id {
                    entry.insert("sessionId".to_owned(), json!(session));
                }
                entry.insert("actor".to_owned(), json!(row.actor));
                buckets.push((key, Value::Object(entry)));
            }
        }
    }
    buckets
        .into_iter()
        .filter(|(_, entry)| {
            entry.get("count").and_then(Value::as_u64).unwrap_or(0) >= threshold as u64
        })
        .map(|(key, entry)| {
            let mut object = Map::new();
            object.insert("key".to_owned(), json!(key));
            if let Some(fields) = entry.as_object() {
                for (field, value) in fields {
                    object.insert(field.clone(), value.clone());
                }
            }
            Value::Object(object)
        })
        .collect()
}

/// Recomendações de autonomia (`recommendAutonomy` do `autonomyGovernor`).
pub fn recommend_autonomy(
    metrics: &[MetricRecord],
    overrides: &[(String, AutonomyLevel)],
    min_executions: usize,
    max_failure_rate: f64,
) -> Vec<Value> {
    let mut buckets: Vec<(String, (usize, usize))> = Vec::new();
    for row in metrics {
        if !matches!(
            row.status,
            crate::control_plane::types::ExecutionStatus::Executed
                | crate::control_plane::types::ExecutionStatus::Failed
        ) {
            continue;
        }
        match buckets
            .iter_mut()
            .find(|(capability, _)| *capability == row.capability_id)
        {
            Some((_, (executions, failures))) => {
                *executions += 1;
                if row.status == crate::control_plane::types::ExecutionStatus::Failed {
                    *failures += 1;
                }
            }
            None => buckets.push((
                row.capability_id.clone(),
                (
                    1,
                    usize::from(row.status == crate::control_plane::types::ExecutionStatus::Failed),
                ),
            )),
        }
    }

    let mut recommendations = buckets
        .into_iter()
        .map(|(capability_id, (executions, failures))| {
            let failure_rate = if executions > 0 {
                failures as f64 / executions as f64
            } else {
                1.0
            };
            let current = overrides
                .iter()
                .find(|(known, _)| *known == capability_id)
                .map(|(_, level)| autonomy_name(*level))
                .unwrap_or("ask_approval");
            let recommended = if executions >= min_executions && failure_rate <= max_failure_rate {
                "autonomous"
            } else {
                "ask_approval"
            };
            let reason = if recommended == "autonomous" {
                format!(
                    "Evidência suficiente ({executions} execuções, {:.2}% de falha).",
                    failure_rate * 100.0
                )
            } else {
                format!(
                    "Evidência insuficiente ({executions} execuções, mínimo {min_executions}; falha {:.2}%).",
                    failure_rate * 100.0
                )
            };
            (
                executions,
                json!({
                    "capabilityId": capability_id,
                    "executions": executions,
                    "failures": failures,
                    "failureRate": (failure_rate * 10_000.0).round() / 10_000.0,
                    "current": current,
                    "recommended": recommended,
                    "reason": reason,
                }),
            )
        })
        .collect::<Vec<_>>();
    recommendations.sort_by(|left, right| right.0.cmp(&left.0));
    recommendations
        .into_iter()
        .map(|(_, value)| value)
        .collect()
}

/// Nome do override como no Node (`autonomous`/`ask_approval`).
pub fn autonomy_name(level: AutonomyLevel) -> &'static str {
    match level {
        AutonomyLevel::Autonomous => "autonomous",
        AutonomyLevel::AskApproval => "ask_approval",
        AutonomyLevel::ReadOnly => "read_only",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::types::ExecutionStatus;

    fn metric(
        capability: &str,
        status: ExecutionStatus,
        duration: u64,
        session: Option<&str>,
    ) -> MetricRecord {
        MetricRecord {
            capability_id: capability.to_owned(),
            status,
            risk: crate::control_plane::types::RiskLevel::Read,
            duration_ms: duration,
            actor: "ana".to_owned(),
            source: crate::control_plane::types::ToolSource::Api,
            session_id: session.map(str::to_owned),
            budget_ms: None,
            budget_exceeded: None,
            timestamp: "2023-11-14T22:13:20.000Z".to_owned(),
        }
    }

    #[test]
    fn resumo_agrega_por_status_e_risco() {
        let metrics = vec![
            metric("a", ExecutionStatus::Executed, 10, Some("s1")),
            metric("b", ExecutionStatus::Failed, 30, Some("s1")),
            metric("a", ExecutionStatus::Denied, 20, None),
        ];
        let summary = summarize_metrics(&metrics, 2, None, None, None);
        assert_eq!(summary["total"], 3);
        assert_eq!(summary["byStatus"]["executed"], 1);
        assert_eq!(summary["byStatus"]["failed"], 1);
        assert_eq!(summary["byStatus"]["denied"], 1);
        assert_eq!(summary["failures"], 2);
        assert_eq!(summary["pendingApprovals"], 2);
        assert_eq!(summary["p50Ms"], 20.0);
        assert_eq!(summary["p95Ms"], 30.0);
        assert_eq!(summary["slowest"][0]["capabilityId"], "b");
        assert_eq!(summary["budgetCompliance"], 1);

        let filtered = summarize_metrics(&metrics, 0, Some("a"), None, None);
        assert_eq!(filtered["total"], 2);
        let by_session = summarize_metrics(&metrics, 0, None, Some("s1"), None);
        assert_eq!(by_session["total"], 2);
    }

    #[test]
    fn trace_filtra_e_limita() {
        let metrics = (0..5)
            .map(|index| {
                metric(
                    &format!("cap{index}"),
                    ExecutionStatus::Executed,
                    1,
                    Some("s1"),
                )
            })
            .collect::<Vec<_>>();
        let trace = read_trace(&metrics, Some("cap2"), None, Some(10.0));
        assert_eq!(trace.len(), 1);
        assert_eq!(trace[0]["capabilityId"], "cap2");
        assert_eq!(read_trace(&metrics, None, None, None).len(), 5);
        assert_eq!(read_trace(&metrics, None, None, Some(2.0)).len(), 2);
    }

    #[test]
    fn loops_agrupam_por_sessao_ator_e_capacidade() {
        let metrics = vec![metric("a", ExecutionStatus::Executed, 1, Some("s1")); 12];
        let loops = detect_loops(&metrics, 1_700_000_060_000, 60_000, 12);
        assert_eq!(loops.len(), 1);
        assert_eq!(loops[0]["key"], "s1|ana|a");
        assert_eq!(loops[0]["count"], 12);
        // Fora da janela do relógio: nada.
        assert!(detect_loops(&metrics, 1_700_000_120_001, 60_000, 12).is_empty());
    }

    #[test]
    fn autonomia_recomenda_com_evidencia() {
        let mut metrics = vec![metric("a", ExecutionStatus::Executed, 1, None); 20];
        metrics.push(metric("b", ExecutionStatus::Failed, 1, None));
        let overrides = vec![("b".to_owned(), AutonomyLevel::Autonomous)];
        let recommendations = recommend_autonomy(&metrics, &overrides, 20, 0.02);
        assert_eq!(recommendations.len(), 2);
        assert_eq!(recommendations[0]["capabilityId"], "a");
        assert_eq!(recommendations[0]["recommended"], "autonomous");
        assert_eq!(recommendations[1]["current"], "autonomous");
        assert_eq!(recommendations[1]["recommended"], "ask_approval");
        assert!(recommendations[1]["reason"]
            .as_str()
            .unwrap_or_default()
            .starts_with("Evidência insuficiente (1 execuções"));
    }
}
