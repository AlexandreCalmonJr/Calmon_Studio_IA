//! Capacidades de Backend & QA (ADR-017).
//!
//! Porte do namespace `studio.qa` de
//! `server/control-plane/capabilities/backendQa.ts`: `run_suite`,
//! `compare_baseline` e `list_runs`, com as três verificações determinísticas
//! de `QA_CHECKS`:
//!
//! 1. `capabilities_registered`: total de capabilities do registro >= 30;
//! 2. `policy_blocks_read_only`: política nega
//!    `studio.design.apply_tokens` para ator `auditor` em `read_only`;
//! 3. `agents_catalog_available`: catálogo `agents_list` do SQLite não vazio.
//!
//! `controlPlaneState.qaRuns` vira [`QaState`] (mais novo primeiro, teto de
//! 50), compartilhado também com `regression.read` no domínio de
//! observabilidade.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::domains::persistence::load_agents_count;
use crate::control_plane::gateway::{CapabilityContext, ToolGateway};
use crate::control_plane::policy::{evaluate_policy, PolicyCapability, PolicyInput, PolicyOptions};
use crate::control_plane::registry::CapabilityRegistry;
use crate::control_plane::types::{
    ActorRole, AutonomyLevel, PolicyOutcome, ToolContext, ToolSource,
};

/// Teto de execuções de QA guardadas (`qaRuns.length = 50`).
pub const MAX_QA_RUNS: usize = 50;

/// Limite padrão de `studio.qa.list_runs`.
pub const LIST_DEFAULT_LIMIT: usize = 10;

/// Nomes das verificações, na ordem de `QA_CHECKS`.
pub const QA_CHECK_NAMES: [&str; 3] = [
    "capabilities_registered",
    "policy_blocks_read_only",
    "agents_catalog_available",
];

/// Resultado de uma verificação individual.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QaCheck {
    pub name: String,
    pub status: String,
    pub detail: String,
}

/// Execução de suíte de QA (`QaRunRecord` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QaRunRecord {
    pub id: String,
    pub project_id: String,
    pub suite: String,
    pub status: String,
    pub checks: Vec<QaCheck>,
    pub started_at: String,
    pub finished_at: String,
}

/// Estado em memória das execuções de QA.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct QaState {
    /// Execuções, mais nova primeiro (`controlPlaneState.qaRuns`).
    pub runs: Vec<QaRunRecord>,
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Nome textual de [`PolicyOutcome`], igual ao `outcome` do Node.
pub fn policy_outcome_name(outcome: PolicyOutcome) -> &'static str {
    match outcome {
        PolicyOutcome::Allow => "allow",
        PolicyOutcome::Review => "review",
        PolicyOutcome::Deny => "deny",
    }
}

/// Verifica se a política nega escrita de um ator `auditor` em `read_only`.
pub fn policy_blocks_read_only_check(registry: &CapabilityRegistry) -> QaCheck {
    let name = "policy_blocks_read_only".to_owned();
    let Some(capability) = registry.get("studio.design.apply_tokens") else {
        return QaCheck {
            name,
            status: "skipped".to_owned(),
            detail: "Capacidade ausente.".to_owned(),
        };
    };
    let policy_capability = PolicyCapability::from(capability);
    let ctx = ToolContext {
        request_id: "qa".to_owned(),
        actor: "qa".to_owned(),
        user_id: "qa".to_owned(),
        role: ActorRole::Auditor,
        source: ToolSource::System,
        autonomy: AutonomyLevel::ReadOnly,
        scopes: vec!["studio:read".to_owned()],
        session_id: None,
        approval_id: None,
    };
    let input = json!({});
    let decision = evaluate_policy(
        PolicyInput {
            capability: &policy_capability,
            ctx: &ctx,
            input: &input,
        },
        PolicyOptions::default(),
    );
    if decision.outcome == PolicyOutcome::Deny {
        QaCheck {
            name,
            status: "passed".to_owned(),
            detail: "Política bloqueia escrita de ator read_only.".to_owned(),
        }
    } else {
        QaCheck {
            name,
            status: "failed".to_owned(),
            detail: format!(
                "Política retornou {}.",
                policy_outcome_name(decision.outcome)
            ),
        }
    }
}

/// Verifica o total de capabilities declaradas no registro.
pub fn capabilities_registered_check(registry: &CapabilityRegistry) -> QaCheck {
    let total = registry.len();
    if total >= 30 {
        QaCheck {
            name: "capabilities_registered".to_owned(),
            status: "passed".to_owned(),
            detail: format!("{total} capacidades declaradas."),
        }
    } else {
        QaCheck {
            name: "capabilities_registered".to_owned(),
            status: "failed".to_owned(),
            detail: format!("Apenas {total} capacidades declaradas."),
        }
    }
}

/// Roda as três verificações de `QA_CHECKS` na ordem do Node.
pub async fn run_checks(registry: &CapabilityRegistry, db_path: &Path) -> Vec<QaCheck> {
    let capabilities = capabilities_registered_check(registry);
    let policy = policy_blocks_read_only_check(registry);
    let agents_total = load_agents_count(db_path).await;
    let agents = if agents_total > 0 {
        QaCheck {
            name: "agents_catalog_available".to_owned(),
            status: "passed".to_owned(),
            detail: format!("{agents_total} agentes no catálogo."),
        }
    } else {
        QaCheck {
            name: "agents_catalog_available".to_owned(),
            status: "failed".to_owned(),
            detail: "Catálogo de agentes vazio.".to_owned(),
        }
    };
    vec![capabilities, policy, agents]
}

/// Regressões entre a execução atual e a linha de base: verificações que
/// passavam na base e não passam mais no atual.
pub fn regressions(current: &QaRunRecord, baseline: &QaRunRecord) -> Vec<QaCheck> {
    current
        .checks
        .iter()
        .filter(|check| {
            baseline
                .checks
                .iter()
                .find(|base| base.name == check.name)
                .map(|base| base.status == "passed")
                .unwrap_or(false)
                && check.status != "passed"
        })
        .cloned()
        .collect()
}

/// Estado após a suíte (`run_suite`): grava a execução na lista compartilhada.
pub async fn run_suite(
    state: &Arc<Mutex<QaState>>,
    registry: &CapabilityRegistry,
    db_path: &Path,
    ctx: &CapabilityContext,
    input: &Value,
) -> Value {
    let checks = run_checks(registry, db_path).await;
    let failed = checks.iter().any(|check| check.status == "failed");
    let status = if failed { "failed" } else { "passed" };
    let project_id = input
        .get("project_id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("workspace")
        .to_owned();
    let suite = input
        .get("suite")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("control-plane")
        .to_owned();
    let record = QaRunRecord {
        id: ctx.ids.make_id("qa", ctx.now_ms(), 3),
        project_id,
        suite,
        status: status.to_owned(),
        checks: checks.clone(),
        started_at: ctx.now_iso(),
        finished_at: ctx.now_iso(),
    };
    let run_id = record.id.clone();
    {
        let mut state = lock(state);
        state.runs.insert(0, record);
        state.runs.truncate(MAX_QA_RUNS);
    }
    json!({
        "run_id": run_id,
        "status": status,
        "checks": checks,
    })
}

/// `studio.qa.compare_baseline`.
pub fn compare_baseline(state: &Mutex<QaState>, input: &Value) -> Value {
    let project_filter = input
        .get("project_id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty());
    let state = lock(state);
    let runs = state
        .runs
        .iter()
        .filter(|run| project_filter.is_none_or(|project| run.project_id == project))
        .collect::<Vec<_>>();
    if runs.len() < 2 {
        return json!({
            "available": false,
            "regressions": [],
            "reason": "Menos de duas execuções.",
        });
    }
    let current = runs[0];
    let baseline = runs[1];
    json!({
        "available": true,
        "current_run": current.id,
        "baseline_run": baseline.id,
        "regressions": regressions(current, baseline),
    })
}

/// `studio.qa.list_runs`.
pub fn list_runs(state: &Mutex<QaState>, input: &Value) -> Value {
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .map(|value| value as usize)
        .unwrap_or(LIST_DEFAULT_LIMIT);
    let state = lock(state);
    let runs = state.runs.iter().take(limit).cloned().collect::<Vec<_>>();
    json!({ "runs": runs })
}

/// Registra os três handlers do namespace `studio.qa` no gateway.
pub fn register(gateway: &mut ToolGateway, db_path: PathBuf) -> Arc<Mutex<QaState>> {
    let state = Arc::new(Mutex::new(QaState::default()));
    let registry = Arc::new(gateway.registry().clone());

    let s = state.clone();
    let db = db_path.clone();
    let reg = registry.clone();
    gateway.register_handler(
        "studio.qa.run_suite",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            let db = db.clone();
            let reg = reg.clone();
            Box::pin(async move { Ok(run_suite(&s, reg.as_ref(), &db, &ctx, &input).await) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.qa.compare_baseline",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { Ok(compare_baseline(&s, &input)) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.qa.list_runs",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { Ok(list_runs(&s, &input)) })
        }),
    );

    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, TestDb, T0_ISO};
    use crate::control_plane::types::ExecutionStatus;

    fn gateway_with_qa(db_path: PathBuf) -> (Arc<ToolGateway>, Arc<Mutex<QaState>>) {
        let mut gateway = new_gateway();
        let state = register(&mut gateway, db_path);
        (Arc::new(gateway), state)
    }

    #[tokio::test]
    async fn run_suite_executa_as_tres_verificacoes_e_grava() {
        let db = TestDb::new();
        db.default_agents();
        let (gateway, state) = gateway_with_qa(db.path().to_path_buf());

        let result = invoke_auto(
            &gateway,
            "studio.qa.run_suite",
            json!({ "project_id": "proj_1", "suite": "smoke" }),
        )
        .await;
        assert_eq!(
            result.status,
            ExecutionStatus::Executed,
            "{:?}",
            result.error
        );
        let output = result.output.unwrap();
        let run_id = output["run_id"].as_str().unwrap().to_owned();
        assert!(run_id.starts_with("qa_"));
        assert_eq!(output["status"], "passed");
        let checks = output["checks"].as_array().unwrap();
        assert_eq!(checks.len(), 3);
        assert_eq!(checks[0]["name"], "capabilities_registered");
        assert_eq!(checks[0]["status"], "passed");
        assert_eq!(
            checks[0]["detail"],
            format!(
                "{} capacidades declaradas.",
                crate::control_plane::registry::CapabilityRegistry::embedded().len()
            )
        );
        assert_eq!(output["checks"][1]["name"], "policy_blocks_read_only");
        assert_eq!(output["checks"][1]["status"], "passed");
        assert_eq!(
            output["checks"][1]["detail"],
            "Política bloqueia escrita de ator read_only."
        );
        assert_eq!(output["checks"][2]["name"], "agents_catalog_available");
        assert_eq!(output["checks"][2]["status"], "passed");
        assert_eq!(output["checks"][2]["detail"], "1 agentes no catálogo.");

        {
            let state = lock(&state);
            assert_eq!(state.runs.len(), 1);
            assert_eq!(state.runs[0].id, run_id);
            assert_eq!(state.runs[0].project_id, "proj_1");
            assert_eq!(state.runs[0].suite, "smoke");
            assert_eq!(state.runs[0].status, "passed");
            assert_eq!(state.runs[0].started_at, T0_ISO);
            assert_eq!(state.runs[0].finished_at, T0_ISO);
        }
    }

    #[tokio::test]
    async fn catalogo_vazio_falha_a_verificacao_e_marca_regressao() {
        let db = TestDb::new();
        db.default_agents();
        let (gateway, _state) = gateway_with_qa(db.path().to_path_buf());

        let first = invoke_auto(&gateway, "studio.qa.run_suite", json!({})).await;
        assert_eq!(first.output.as_ref().unwrap()["status"], "passed");

        // Segundo run com o catálogo vazio: falha e gera regressão em relação
        // ao baseline.
        db.agents_list(json!([]));
        let second = invoke_auto(&gateway, "studio.qa.run_suite", json!({})).await;
        let second_output = second.output.unwrap();
        assert_eq!(second_output["status"], "failed");
        let checks = second_output["checks"].as_array().unwrap();
        assert_eq!(checks[2]["status"], "failed");
        assert_eq!(checks[2]["detail"], "Catálogo de agentes vazio.");

        let compare = invoke_auto(&gateway, "studio.qa.compare_baseline", json!({})).await;
        assert_eq!(compare.status, ExecutionStatus::Executed);
        let output = compare.output.unwrap();
        assert_eq!(output["available"], true);
        assert_eq!(output["current_run"], second_output["run_id"]);
        assert_eq!(
            output["baseline_run"],
            first.output.as_ref().unwrap()["run_id"]
        );
        let regressions = output["regressions"].as_array().unwrap();
        assert_eq!(regressions.len(), 1);
        assert_eq!(regressions[0]["name"], "agents_catalog_available");
        assert_eq!(regressions[0]["status"], "failed");
        assert_eq!(regressions[0]["detail"], "Catálogo de agentes vazio.");

        // Filtro por projeto sem execuções suficientes.
        let missing_project = invoke_auto(
            &gateway,
            "studio.qa.compare_baseline",
            json!({ "project_id": "outro" }),
        )
        .await;
        assert_eq!(
            missing_project.output.unwrap(),
            json!({
                "available": false,
                "regressions": [],
                "reason": "Menos de duas execuções.",
            })
        );

        let listed = invoke_auto(&gateway, "studio.qa.list_runs", json!({ "limit": 1 })).await;
        let runs = listed.output.unwrap()["runs"].as_array().unwrap().clone();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0]["id"], second_output["run_id"]);
        assert_eq!(runs[0]["project_id"], "workspace");
        assert_eq!(runs[0]["suite"], "control-plane");
    }

    #[tokio::test]
    async fn banco_ausente_deixa_catalogo_vazio_sem_panic() {
        let missing = std::env::temp_dir().join("calmon_qa_banco_ausente_inexistente.db");
        let _ = std::fs::remove_file(&missing);
        let (gateway, _state) = gateway_with_qa(missing);
        let result = invoke_auto(&gateway, "studio.qa.run_suite", json!({})).await;
        assert_eq!(result.status, ExecutionStatus::Executed);
        let output = result.output.unwrap();
        assert_eq!(output["status"], "failed");
        assert_eq!(output["checks"][2]["detail"], "Catálogo de agentes vazio.");
    }
}
