//! Tipos compartilhados do control plane em Rust.
//!
//! Espelham o subconjunto de `server/control-plane/types.ts` usado pelo
//! registro de capacidades e pela política (fatias 3a/3b do ADR-017). O estado
//! mutável do Node (`store`, `registerUndo`) entra nas fatias de gateway.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Nível de risco de uma capacidade (`RiskLevel` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RiskLevel {
    Read,
    Write,
    Destructive,
    External,
}

impl RiskLevel {
    /// String usada nos campos de auditoria/métrica do Node (`read`, `write`...).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Destructive => "destructive",
            Self::External => "external",
        }
    }
}

/// Resultado da política determinística (`PolicyOutcome` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PolicyOutcome {
    Allow,
    Review,
    Deny,
}

/// Autonomia do ator (`AutonomyLevel` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutonomyLevel {
    ReadOnly,
    #[default]
    AskApproval,
    Autonomous,
}

/// Papel do ator (`ActorRole` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActorRole {
    Admin,
    Developer,
    Auditor,
    #[default]
    Companion,
    System,
}

/// Origem da chamada (`ToolSource` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolSource {
    Voice,
    Chat,
    Ui,
    Agent,
    #[default]
    Api,
    Workflow,
    System,
}

/// Contexto do turno passado às capacidades (`ToolContext` do Node, sem store).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolContext {
    pub request_id: String,
    pub actor: String,
    pub user_id: String,
    pub role: ActorRole,
    pub source: ToolSource,
    pub autonomy: AutonomyLevel,
    pub scopes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval_id: Option<String>,
}

impl ToolContext {
    /// Contexto mínimo para testes: sem sessão nem aprovação.
    pub fn new(role: ActorRole, autonomy: AutonomyLevel, scopes: Vec<String>) -> Self {
        Self {
            request_id: "req_test".to_owned(),
            actor: "test".to_owned(),
            user_id: "user_test".to_owned(),
            role,
            source: ToolSource::Api,
            autonomy,
            scopes,
            session_id: None,
            approval_id: None,
        }
    }
}

/// Estado de execução de uma capacidade (`ExecutionStatus` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionStatus {
    Executed,
    PendingApproval,
    Denied,
    Failed,
    Undone,
}

impl ExecutionStatus {
    /// String usada em auditoria/status do Node (`executed`, `pending_approval`...).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Executed => "executed",
            Self::PendingApproval => "pending_approval",
            Self::Denied => "denied",
            Self::Failed => "failed",
            Self::Undone => "undone",
        }
    }
}

/// Estado de uma aprovação (`ApprovalRequest['status']` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalStatus {
    Pending,
    Approved,
    Rejected,
}

impl ApprovalStatus {
    /// String usada em `approval_<status>` e no JSON do Node.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Approved => "approved",
            Self::Rejected => "rejected",
        }
    }
}

/// Contexto original do solicitante, preservado dentro da aprovação.
///
/// `decideApproval` reexecuta com ele, nunca com um contexto elevado de admin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestContext {
    pub role: ActorRole,
    pub autonomy: AutonomyLevel,
    pub scopes: Vec<String>,
    pub actor: String,
    pub user_id: String,
    pub source: ToolSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

/// Pedido de aprovação humana (`ApprovalRequest` do Node).
///
/// Campos opcionais usam `skip_serializing_if` para reproduzir o JSON do Node,
/// que omite chaves `undefined`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub id: String,
    pub capability_id: String,
    pub title: String,
    pub summary: String,
    pub risk: RiskLevel,
    pub input: Value,
    pub actor: String,
    pub user_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub source: ToolSource,
    pub status: ApprovalStatus,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub consumed_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub consumed_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decided_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decided_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_context: Option<RequestContext>,
    /// Preenchido por `decideApproval` depois de executar a capacidade.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub execution: Option<ApprovalExecution>,
}

/// Resumo da execução disparada por uma aprovação (`approval.execution` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalExecution {
    pub status: ExecutionStatus,
    pub ok: bool,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// Resultado de uma chamada de capacidade pelo gateway (`ToolResult` do Node).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub ok: bool,
    pub status: ExecutionStatus,
    pub capability_id: String,
    pub request_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<ApprovalRequest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_id: Option<String>,
    pub duration_ms: u64,
}

/// Métrica de execução (`MetricRecord` de `server/control-plane/state.ts`).
///
/// O gateway grava um registro por chamada (inclusive `failed`, `denied` e
/// `pending_approval`) no log em memória limitado a 2.000 entradas, como
/// `recordMetric` + `pushMetric`. `budget_ms` vem de `latencyBudgetMs` da
/// capacidade quando houver; o manifesto atual não exporta esse campo, então
/// fica `None` até o registro ganhar o orçamento (fatia 3e).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricRecord {
    pub capability_id: String,
    pub status: ExecutionStatus,
    pub risk: RiskLevel,
    pub duration_ms: u64,
    pub actor: String,
    pub source: ToolSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub budget_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub budget_exceeded: Option<bool>,
    pub timestamp: String,
}

/// Códigos tipados de recusa de aprovação (`ApprovalValidation` do Node).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalErrorCode {
    NotFound,
    AlreadyConsumed,
    Expired,
    Rejected,
    PendingHumanDecision,
    CapabilityMismatch,
    InputMismatch,
    OwnerMismatch,
    ContextMissing,
    CapabilityNotFound,
}

impl ApprovalErrorCode {
    /// Código exato devolvido pelo Node em `ToolResult.code`/`error`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotFound => "approval_not_found",
            Self::AlreadyConsumed => "approval_already_consumed",
            Self::Expired => "approval_expired",
            Self::Rejected => "approval_rejected",
            Self::PendingHumanDecision => "approval_pending_human_decision",
            Self::CapabilityMismatch => "approval_capability_mismatch",
            Self::InputMismatch => "approval_input_mismatch",
            Self::OwnerMismatch => "approval_owner_mismatch",
            Self::ContextMissing => "approval_context_missing",
            Self::CapabilityNotFound => "capability_not_found",
        }
    }
}

/// Recusa de aprovação com motivo em português (mensagens do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRejection {
    pub code: ApprovalErrorCode,
    pub reason: String,
}

/// Entrada visível do ledger de undo (`UndoLedgerEntryView` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoEntryView {
    pub id: String,
    pub capability_id: String,
    pub actor: String,
    pub label: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undone_at: Option<String>,
}

/// Entrada de auditoria recebida por `recordAuditEntry` (Node).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntryInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<String>,
    pub actor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resource: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
    pub details: String,
}

/// Registro de auditoria em memória (`serverState.auditLogs` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditRecord {
    pub id: String,
    pub timestamp: String,
    pub actor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resource: Option<String>,
    pub status: String,
    pub severity: String,
    pub details: String,
}
