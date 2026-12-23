//! Helpers de teste compartilhados pelos domínios do control plane.

use std::path::PathBuf;

use calmon_storage::AgentsRepository;
use serde_json::{json, Value};
use tempfile::TempDir;

use crate::control_plane::approvals::DecisionAction;
use crate::control_plane::clock::{FixedClock, SequentialIdSource};
use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::registry::CapabilityRegistry;
use crate::control_plane::types::{
    ActorRole, AutonomyLevel, ExecutionStatus, ToolContext, ToolResult, ToolSource,
};

pub const T0: i64 = 1_700_000_000_000;
pub const T0_ISO: &str = "2023-11-14T22:13:20.000Z";

/// Contexto de administrador autônomo (mesmo usado nos testes do gateway).
pub fn admin_ctx() -> ToolContext {
    ToolContext {
        request_id: "req_test".to_owned(),
        actor: "tester".to_owned(),
        user_id: "tester".to_owned(),
        role: ActorRole::Admin,
        source: ToolSource::Api,
        autonomy: AutonomyLevel::Autonomous,
        scopes: vec!["*".to_owned()],
        session_id: None,
        approval_id: None,
    }
}

/// Gateway com o registro embutido e relógio/ids determinísticos.
pub fn new_gateway() -> ToolGateway {
    ToolGateway::new(
        std::sync::Arc::new(CapabilityRegistry::embedded().clone()),
        std::sync::Arc::new(FixedClock::new(T0)),
        std::sync::Arc::new(SequentialIdSource::new(0)),
    )
}

/// Invoca e aprova automaticamente quando a política pede revisão.
pub async fn invoke_auto(gateway: &ToolGateway, capability_id: &str, input: Value) -> ToolResult {
    let ctx = admin_ctx();
    let result = gateway
        .invoke_capability(capability_id, Some(input), &ctx, None)
        .await;
    if result.status == ExecutionStatus::PendingApproval {
        if let Some(approval) = &result.approval {
            let decision = gateway
                .decide_approval(&approval.id, DecisionAction::Approve, "tester", None)
                .await;
            if let Some(inner) = decision.result {
                return inner;
            }
        }
    }
    result
}

/// Banco SQLite temporário para testes de namespaces e `audit_logs`.
pub struct TestDb {
    path: PathBuf,
    _dir: TempDir,
}

impl TestDb {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, b"").unwrap();
        Self { path, _dir: dir }
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }

    pub fn execute_batch(&self, sql: &str) {
        calmon_storage::ChatRepository::writable(&self.path)
            .unwrap()
            .connection()
            .execute_batch(sql)
            .unwrap();
    }

    pub fn ensure_snapshots(&self) {
        self.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );",
        );
    }

    pub fn save_namespace(&self, namespace: &str, value: &Value) {
        self.ensure_snapshots();
        AgentsRepository::writable(&self.path)
            .unwrap()
            .save_namespace(namespace, value)
            .unwrap();
    }

    pub fn seed_default_tables(&self) {
        self.ensure_snapshots();
        self.execute_batch(
            "CREATE TABLE IF NOT EXISTS audit_logs (
                id TEXT PRIMARY KEY,
                action TEXT NOT NULL,
                actor TEXT NOT NULL DEFAULT 'system',
                resource TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );",
        );
    }

    pub fn agents_list(&self, agents: Value) {
        self.save_namespace("agents_list", &agents);
    }

    pub fn default_agents(&self) {
        self.agents_list(json!([{ "role": "calmon_master", "name": "Maestro" }]));
    }
}
