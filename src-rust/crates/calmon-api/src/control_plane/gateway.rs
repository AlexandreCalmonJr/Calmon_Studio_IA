//! Gateway de execução de capacidades (fatia 3d do ADR-017).
//!
//! Porte de `invokeCapability` + `decideApproval` de
//! `server/control-plane/toolGateway.ts`: o único caminho pelo qual uma
//! capacidade é executada. O modelo nunca chama um handler diretamente.
//!
//! # Pipeline (mesma ordem do Node)
//!
//! 1. capacidade existe no registro;
//! 2. input validado pelo schema ([`schema::validate`]), com os dados
//!    parseados seguindo para o handler;
//! 3. aprovação (se houver `approval_id`) validada de verdade: existe, não
//!    consumida, não expirada, aprovada por humano, mesma capacidade, mesmo
//!    hash da entrada e mesmo dono;
//! 4. política ([`evaluate_policy`]) com kill switch, aprovação validada e
//!    override de autonomia injetados;
//! 5. `review` cria uma aprovação e devolve `pending_approval` **sem
//!    executar**;
//! 6. aprovação consumida de forma atômica antes do `await` do handler;
//! 7. handler executa, registros de undo são gravados no ledger;
//! 8. auditoria e métrica sempre, inclusive em falha/negação.
//!
//! # Estado
//!
//! Tudo em memória, como o `serverState` do Node: aprovações (teto de 500),
//! undo (100), auditoria (2.000) e métricas (2.000). A persistência em SQLite
//! entra na 3e/3f sob o lease de escrita; este módulo não abre conexão.
//!
//! Relógio e ids são injetados ([`Clock`], [`IdSource`]), então TTL,
//! expiração, ids e auditoria são determinísticos nos testes.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::control_plane::approvals::{
    approval_expiry_ms, ApprovalStore, CreateApproval, DecisionAction,
};
use crate::control_plane::audit::{AuditLog, AuditSink};
use crate::control_plane::clock::{base36, Clock, IdSource};
use crate::control_plane::policy::{
    evaluate_policy, normalize_scopes, PolicyCapability, PolicyInput, PolicyOptions,
};
use crate::control_plane::registry::{CapabilityDescriptor, CapabilityRegistry};
use crate::control_plane::schema;
use crate::control_plane::types::{
    ApprovalExecution, ApprovalRequest, ApprovalStatus, AuditEntryInput, AuditRecord,
    AutonomyLevel, ExecutionStatus, MetricRecord, ToolContext, ToolResult, UndoEntryView,
};
use crate::control_plane::undo::{UndoLedger, UndoOutcome};
use serde_json::json;

/// Teto do log de métricas em memória (`MAX_METRICS` de `state.ts`).
pub const MAX_METRICS: usize = 2_000;

/// Registro de undo pedido por um handler (`UndoRegistration` do Node).
pub struct UndoRegistration {
    /// Rótulo exibido na trilha de passos.
    pub label: String,
    /// Operação inversa; deve ser idempotente.
    pub run: crate::control_plane::undo::UndoAction,
}

impl UndoRegistration {
    /// Monta o registro a partir do rótulo e da ação inversa.
    pub fn new(label: impl Into<String>, run: crate::control_plane::undo::UndoAction) -> Self {
        Self {
            label: label.into(),
            run,
        }
    }
}

/// Contexto entregue ao handler de uma capacidade.
///
/// Espelha o `ToolContext` do Node com `registerUndo` preenchido pelo gateway.
/// O que o Node importa de módulos globais nos handlers (relógio, ledger de
/// undo, kill switch e aprovações) é passado explicitamente aqui, sem estado
/// global: `None` nos testes de domínio puro.
#[derive(Clone)]
pub struct CapabilityContext {
    /// Contexto do turno (ator, papel, autonomia, escopos, aprovação).
    pub tool: ToolContext,
    /// Relógio do gateway (o `nowIso()`/`Date.now()` do Node).
    pub clock: Arc<dyn Clock>,
    /// Fonte de ids do gateway (o `crypto.randomBytes` do Node).
    pub ids: Arc<dyn IdSource>,
    undo_registrations: Arc<Mutex<Vec<UndoRegistration>>>,
    undo_ledger: Option<Arc<tokio::sync::Mutex<UndoLedger>>>,
    kill_switch: Option<Arc<AtomicBool>>,
    approvals: Option<Arc<Mutex<ApprovalStore>>>,
}

impl CapabilityContext {
    /// Contexto mínimo para testes de domínio: sem serviços do gateway.
    pub fn new(tool: ToolContext, clock: Arc<dyn Clock>, ids: Arc<dyn IdSource>) -> Self {
        Self {
            tool,
            clock,
            ids,
            undo_registrations: Arc::new(Mutex::new(Vec::new())),
            undo_ledger: None,
            kill_switch: None,
            approvals: None,
        }
    }

    /// Registra a operação inversa de uma escrita.
    pub fn register_undo(&self, registration: UndoRegistration) {
        lock(&self.undo_registrations).push(registration);
    }

    /// Registros de undo acumulados; o gateway drena depois do handler.
    pub fn take_undo_registrations(&self) -> Vec<UndoRegistration> {
        std::mem::take(&mut *lock(&self.undo_registrations))
    }

    /// Desfaz uma entrada específica ou a mais recente no ledger do gateway.
    ///
    /// `None` quando o contexto não tem ledger (teste de domínio puro).
    pub async fn perform_undo(&self, id: Option<&str>) -> Option<UndoOutcome> {
        let ledger = self.undo_ledger.as_ref()?;
        let mut ledger = ledger.lock().await;
        Some(match id {
            Some(id) => ledger.perform_with_clock(id, self.clock.as_ref()).await,
            None => ledger.latest_with_clock(self.clock.as_ref()).await,
        })
    }

    /// Estado atual do kill switch (`None` fora do gateway).
    pub fn kill_switch_active(&self) -> Option<bool> {
        self.kill_switch
            .as_ref()
            .map(|flag| flag.load(Ordering::SeqCst))
    }

    /// Liga/desliga a contenção global (`serverState.killSwitchActive` do Node).
    pub fn set_kill_switch(&self, active: bool) {
        if let Some(flag) = &self.kill_switch {
            flag.store(active, Ordering::SeqCst);
        }
    }

    /// Handle do kill switch para closures de undo (restaura o estado anterior
    /// sem capturar o contexto inteiro, evitando ciclos com o ledger).
    pub fn kill_switch_handle(&self) -> Option<Arc<AtomicBool>> {
        self.kill_switch.clone()
    }

    /// Quantidade de aprovações pendentes no gateway (`None` fora dele).
    pub fn pending_approvals(&self) -> Option<usize> {
        self.approvals
            .as_ref()
            .map(|store| lock(store).pending().len())
    }

    /// Instante atual em ISO-8601 (o `nowIso()` do Node).
    pub fn now_iso(&self) -> String {
        self.clock.now_iso()
    }

    /// Instante atual em milissegundos desde a epoch.
    pub fn now_ms(&self) -> i64 {
        self.clock.now_ms()
    }
}

/// Futuro de um handler de capacidade.
pub type CapabilityFuture = Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>;

/// Handler de capacidade: recebe o input já validado e o contexto do gateway.
pub type CapabilityHandler =
    Arc<dyn Fn(Value, CapabilityContext) -> CapabilityFuture + Send + Sync>;

/// Resultado de `decideApproval` (mesmo formato do Node).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecideApprovalResult {
    /// `true` quando a decisão foi aceita (mesmo que a execução falhe).
    pub ok: bool,
    /// Aprovação atualizada, quando existir.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<ApprovalRequest>,
    /// Resultado da execução disparada por um `approve`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<ToolResult>,
    /// Código de erro do Node (`approval_not_found`, `approval_expired`...).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Gateway com estado em memória e dependências injetáveis.
///
/// Os campos compartilhados com os handlers (`approvals`, `undo`,
/// `kill_switch`) são `Arc`: o [`CapabilityContext`] recebe clones deles, como
/// o Node importa os módulos globais, mas sem nenhuma variável estática.
pub struct ToolGateway {
    registry: Arc<CapabilityRegistry>,
    handlers: HashMap<String, CapabilityHandler>,
    approvals: Arc<Mutex<ApprovalStore>>,
    undo: Arc<tokio::sync::Mutex<UndoLedger>>,
    audit: Mutex<AuditLog>,
    /// Buffer das métricas (mais nova primeiro, teto de 2.000), compartilhado
    /// com o domínio de observabilidade (`metrics.read`/`trace.read`).
    metrics: Arc<Mutex<Vec<MetricRecord>>>,
    kill_switch: Arc<AtomicBool>,
    /// Overrides de autonomia por capacidade, na ordem de inserção (como o
    /// `Map` do Node), compartilhados com o domínio de governança.
    autonomy_overrides: Arc<Mutex<Vec<(String, AutonomyLevel)>>>,
    clock: Arc<dyn Clock>,
    ids: Arc<dyn IdSource>,
    audit_sink: Option<Arc<dyn AuditSink>>,
}

impl std::fmt::Debug for ToolGateway {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ToolGateway")
            .field("capabilities", &self.registry.len())
            .field("handlers", &self.handlers.len())
            .field("kill_switch_active", &self.kill_switch_active())
            .field("approvals", &lock(&self.approvals).len())
            .finish()
    }
}

impl ToolGateway {
    /// Gateway vazio (sem handlers) sobre um registro de capacidades.
    pub fn new(
        registry: Arc<CapabilityRegistry>,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdSource>,
    ) -> Self {
        Self {
            registry,
            handlers: HashMap::new(),
            approvals: Arc::new(Mutex::new(ApprovalStore::new())),
            undo: Arc::new(tokio::sync::Mutex::new(UndoLedger::new())),
            audit: Mutex::new(AuditLog::new()),
            metrics: Arc::new(Mutex::new(Vec::new())),
            kill_switch: Arc::new(AtomicBool::new(false)),
            autonomy_overrides: Arc::new(Mutex::new(Vec::new())),
            clock,
            ids,
            audit_sink: None,
        }
    }

    /// Registro de capacidades usado pelo gateway.
    pub fn registry(&self) -> &CapabilityRegistry {
        &self.registry
    }

    /// Id de requisição no formato do Node: `req_<base36(ms)>_<6 hex>`.
    pub fn request_id(&self) -> String {
        self.ids.make_id("req", self.clock.now_ms(), 3)
    }

    /// Relógio injetado do gateway.
    pub fn clock(&self) -> &dyn Clock {
        self.clock.as_ref()
    }

    /// Cópia compartilhada do relógio (para contextos de domínio puros).
    pub fn clock_handle(&self) -> Arc<dyn Clock> {
        self.clock.clone()
    }

    /// Fonte de ids do gateway (para serviços de domínio puros).
    pub fn id_source(&self) -> Arc<dyn IdSource> {
        self.ids.clone()
    }

    /// Registra o handler de uma capacidade (substitui o anterior).
    pub fn register_handler(
        &mut self,
        capability_id: impl Into<String>,
        handler: CapabilityHandler,
    ) {
        self.handlers.insert(capability_id.into(), handler);
    }

    /// Liga um destino externo de auditoria (SQLite entra na 3e sob lease).
    pub fn set_audit_sink(&mut self, sink: Arc<dyn AuditSink>) {
        self.audit_sink = Some(sink);
    }

    /// Estado do kill switch (injetado, nunca global).
    pub fn set_kill_switch(&self, active: bool) {
        self.kill_switch.store(active, Ordering::SeqCst);
    }

    /// `true` quando o kill switch está ativo.
    pub fn kill_switch_active(&self) -> bool {
        self.kill_switch.load(Ordering::SeqCst)
    }

    /// Define o override de autonomia de uma capacidade (`None` remove).
    ///
    /// Atualiza no lugar quando já existe, preservando a ordem de inserção do
    /// `Map` do Node.
    pub fn set_autonomy_override(
        &self,
        capability_id: &str,
        override_level: Option<AutonomyLevel>,
    ) {
        set_autonomy_override_value(
            &mut lock(&self.autonomy_overrides),
            capability_id,
            override_level,
        );
    }

    /// Cópia compartilhada do buffer de métricas (mesmo limite/ordem).
    pub fn metrics_handle(&self) -> Arc<Mutex<Vec<MetricRecord>>> {
        self.metrics.clone()
    }

    /// Cópia compartilhada dos overrides de autonomia.
    pub fn autonomy_overrides_handle(&self) -> Arc<Mutex<Vec<(String, AutonomyLevel)>>> {
        self.autonomy_overrides.clone()
    }

    /// Cópia compartilhada do store de aprovações.
    pub fn approvals_handle(&self) -> Arc<Mutex<ApprovalStore>> {
        self.approvals.clone()
    }

    /// Override de autonomia atual de uma capacidade.
    pub fn autonomy_override(&self, capability_id: &str) -> Option<AutonomyLevel> {
        lock(&self.autonomy_overrides)
            .iter()
            .find(|(known, _)| known == capability_id)
            .map(|(_, level)| *level)
    }

    /// Overrides na ordem de inserção (`listAutonomyOverrides`).
    pub fn autonomy_overrides(&self) -> Vec<(String, AutonomyLevel)> {
        lock(&self.autonomy_overrides).clone()
    }

    /// Aprovações em memória, do mais novo para o mais antigo.
    pub fn approvals(&self) -> Vec<ApprovalRequest> {
        lock(&self.approvals).list().to_vec()
    }

    /// Apenas aprovações pendentes (`pendingApprovalPayload`).
    pub fn pending_approvals(&self) -> Vec<ApprovalRequest> {
        lock(&self.approvals)
            .pending()
            .into_iter()
            .cloned()
            .collect()
    }

    /// Aprovação por id.
    pub fn find_approval(&self, id: &str) -> Option<ApprovalRequest> {
        lock(&self.approvals).find(id).cloned()
    }

    /// Registros de auditoria, do mais novo para o mais antigo.
    pub fn audit_entries(&self, limit: usize) -> Vec<AuditRecord> {
        lock(&self.audit).list(limit)
    }

    /// Métricas de execução, da mais nova para a mais antiga.
    pub fn metrics(&self) -> Vec<MetricRecord> {
        lock(&self.metrics).clone()
    }

    /// Entradas do ledger de undo, do mais novo para o mais antigo.
    pub async fn list_undo(&self, limit: usize) -> Vec<UndoEntryView> {
        self.undo.lock().await.list(limit)
    }

    /// Executa a operação inversa de uma entrada de undo.
    pub async fn perform_undo(&self, id: &str) -> UndoOutcome {
        self.undo
            .lock()
            .await
            .perform_with_clock(id, self.clock.as_ref())
            .await
    }

    /// Desfaz a entrada mais recente ainda não desfeita.
    pub async fn undo_latest(&self) -> UndoOutcome {
        self.undo
            .lock()
            .await
            .latest_with_clock(self.clock.as_ref())
            .await
    }

    /// `undo_latest` com a auditoria da rota `POST /control-plane/undo/latest`.
    ///
    /// Só registra auditoria em sucesso, como o Node; `POST /undo/:id` não
    /// audita.
    pub async fn undo_latest_audited(&self, actor: &str) -> UndoOutcome {
        let outcome = self.undo_latest().await;
        if outcome.ok {
            let label = outcome
                .entry
                .as_ref()
                .map(|entry| entry.label.as_str())
                .filter(|label| !label.is_empty())
                .unwrap_or("sem rótulo");
            self.record_audit(
                actor,
                "undo.latest",
                "control-plane",
                "executed",
                "write",
                format!("Undo executado: {label}"),
            );
        }
        outcome
    }

    /// Limpa o ledger de undo.
    pub async fn clear_undo(&self) {
        self.undo.lock().await.clear();
    }

    /// Duração em ms desde `started_at` (nunca negativa).
    fn elapsed_ms(&self, started_at: i64) -> u64 {
        u64::try_from(self.clock.now_ms().saturating_sub(started_at)).unwrap_or(0)
    }

    /// Grava a métrica da chamada (unshift + teto), como `recordMetric`.
    fn record_metric(
        &self,
        capability: &CapabilityDescriptor,
        status: ExecutionStatus,
        started_at: i64,
        ctx: &ToolContext,
    ) {
        let duration_ms = self.elapsed_ms(started_at);
        // `recordMetric`: orçamento só quando positivo; excedido só com orçamento.
        let budget_ms = capability.latency_budget_ms.filter(|budget| *budget > 0);
        let record = MetricRecord {
            capability_id: capability.id.clone(),
            status,
            risk: capability.risk,
            duration_ms,
            actor: ctx.actor.clone(),
            source: ctx.source,
            session_id: ctx.session_id.clone(),
            budget_ms,
            budget_exceeded: budget_ms.map(|budget| duration_ms > budget),
            timestamp: self.clock.now_iso(),
        };
        let mut metrics = lock(&self.metrics);
        metrics.insert(0, record);
        metrics.truncate(MAX_METRICS);
    }

    /// Grava uma entrada de auditoria com os fallbacks do `recordAuditEntry`.
    fn record_audit(
        &self,
        actor: &str,
        action: &str,
        resource: &str,
        status: &str,
        severity: &str,
        details: String,
    ) {
        let entry = AuditEntryInput {
            timestamp: None,
            actor: actor.to_owned(),
            action: Some(action.to_owned()),
            operation: None,
            resource: Some(resource.to_owned()),
            status: Some(status.to_owned()),
            severity: Some(severity.to_owned()),
            details,
        };
        let mut audit = lock(&self.audit);
        let sink = self.audit_sink.as_deref();
        audit.record_with_sink(entry, self.clock.as_ref(), self.ids.as_ref(), sink);
    }

    /// Executa uma capacidade pelo pipeline completo do gateway.
    ///
    /// `input` `None` equivale a `{}` (o `options.input === undefined` do
    /// Node); `Some(Value::Null)` continua sendo `null` e falha na validação.
    /// `approval_id` tem prioridade sobre `ctx.approval_id`.
    pub async fn invoke_capability(
        &self,
        capability_id: &str,
        input: Option<Value>,
        ctx: &ToolContext,
        approval_id: Option<&str>,
    ) -> ToolResult {
        let started_at = self.clock.now_ms();
        let request_id = ctx.request_id.clone();

        let Some(capability) = self.registry.get(capability_id) else {
            return ToolResult {
                ok: false,
                status: ExecutionStatus::Failed,
                capability_id: capability_id.to_owned(),
                request_id,
                output: None,
                error: Some(format!("Capacidade desconhecida: {capability_id}")),
                code: None,
                approval: None,
                undo_id: None,
                duration_ms: self.elapsed_ms(started_at),
            };
        };

        let raw_input = input.unwrap_or_else(|| json!({}));
        let parsed = match schema::validate(&capability.input_schema, &raw_input) {
            Ok(parsed) => parsed,
            Err(issues) => {
                self.record_metric(capability, ExecutionStatus::Failed, started_at, ctx);
                return ToolResult {
                    ok: false,
                    status: ExecutionStatus::Failed,
                    capability_id: capability.id.clone(),
                    request_id,
                    output: None,
                    error: Some(format!(
                        "Entrada inválida: {}",
                        schema::format_issues(&issues)
                    )),
                    code: None,
                    approval: None,
                    undo_id: None,
                    duration_ms: self.elapsed_ms(started_at),
                };
            }
        };

        // Contexto efetivo: escopos padrão do papel quando vazios e aprovação
        // explícita com prioridade sobre a do contexto (`||` do Node).
        let mut effective = ctx.clone();
        if effective.scopes.is_empty() {
            effective.scopes = normalize_scopes(effective.role);
        }
        if let Some(id) = approval_id.filter(|id| !id.is_empty()) {
            effective.approval_id = Some(id.to_owned());
        }

        let mut approval_validated = false;
        if let Some(id) = effective.approval_id.clone() {
            match lock(&self.approvals).validate(
                &id,
                &capability.id,
                &parsed,
                &effective,
                self.clock.now_ms(),
            ) {
                Ok(()) => approval_validated = true,
                Err(rejection) => {
                    let code = rejection.code.as_str();
                    self.record_audit(
                        &effective.actor,
                        &capability.id,
                        &capability.namespace,
                        "denied",
                        capability.risk.as_str(),
                        format!(
                            "Aprovação inválida ({code}): {} | approval={id} | entrada={}",
                            rejection.reason,
                            crate::control_plane::approvals::summarize_input(&parsed)
                        ),
                    );
                    self.record_metric(capability, ExecutionStatus::Denied, started_at, &effective);
                    return ToolResult {
                        ok: false,
                        status: ExecutionStatus::Denied,
                        capability_id: capability.id.clone(),
                        request_id,
                        output: None,
                        error: Some(rejection.reason),
                        code: Some(code.to_owned()),
                        approval: None,
                        undo_id: None,
                        duration_ms: self.elapsed_ms(started_at),
                    };
                }
            }
        }

        let policy_capability = PolicyCapability::from(capability);
        let decision = evaluate_policy(
            PolicyInput {
                capability: &policy_capability,
                ctx: &effective,
                input: &parsed,
            },
            PolicyOptions {
                kill_switch_active: self.kill_switch_active(),
                approval_validated,
                autonomy_override: self.autonomy_override(&capability.id),
            },
        );

        if decision.outcome == crate::control_plane::types::PolicyOutcome::Deny {
            self.record_audit(
                &effective.actor,
                &capability.id,
                &capability.namespace,
                "denied",
                capability.risk.as_str(),
                format!(
                    "Negado: {} | entrada={}",
                    decision.reason,
                    crate::control_plane::approvals::summarize_input(&parsed)
                ),
            );
            self.record_metric(capability, ExecutionStatus::Denied, started_at, &effective);
            return ToolResult {
                ok: false,
                status: ExecutionStatus::Denied,
                capability_id: capability.id.clone(),
                request_id,
                output: None,
                error: Some(decision.reason),
                code: None,
                approval: None,
                undo_id: None,
                duration_ms: self.elapsed_ms(started_at),
            };
        }

        if decision.outcome == crate::control_plane::types::PolicyOutcome::Review {
            let approval = lock(&self.approvals).create(
                CreateApproval {
                    capability_id: &capability.id,
                    title: &capability.title,
                    risk: capability.risk,
                    input: &parsed,
                    ctx: &effective,
                    reason: &decision.reason,
                },
                self.clock.as_ref(),
                self.ids.as_ref(),
            );
            self.record_metric(
                capability,
                ExecutionStatus::PendingApproval,
                started_at,
                &effective,
            );
            return ToolResult {
                ok: true,
                status: ExecutionStatus::PendingApproval,
                capability_id: capability.id.clone(),
                request_id,
                output: None,
                error: None,
                code: None,
                approval: Some(approval),
                undo_id: None,
                duration_ms: self.elapsed_ms(started_at),
            };
        }

        // Consome a aprovação antes de executar: no máximo uma execução.
        if approval_validated {
            if let Some(id) = effective.approval_id.clone() {
                let consumed = lock(&self.approvals).consume(&id, &effective, self.clock.as_ref());
                if !consumed {
                    self.record_audit(
                        &effective.actor,
                        &capability.id,
                        &capability.namespace,
                        "denied",
                        capability.risk.as_str(),
                        format!("Aprovação já consumida em execução concorrente | approval={id}"),
                    );
                    return ToolResult {
                        ok: false,
                        status: ExecutionStatus::Denied,
                        capability_id: capability.id.clone(),
                        request_id,
                        output: None,
                        error: Some("Aprovação já utilizada (uso único).".to_owned()),
                        code: Some("approval_already_consumed".to_owned()),
                        approval: None,
                        undo_id: None,
                        duration_ms: self.elapsed_ms(started_at),
                    };
                }
            }
        }

        let Some(handler) = self.handlers.get(&capability.id).cloned() else {
            self.record_audit(
                &effective.actor,
                &capability.id,
                &capability.namespace,
                "failed",
                capability.risk.as_str(),
                format!(
                    "Capacidade sem handler registrado no gateway Rust: {}",
                    capability.id
                ),
            );
            self.record_metric(capability, ExecutionStatus::Failed, started_at, &effective);
            return ToolResult {
                ok: false,
                status: ExecutionStatus::Failed,
                capability_id: capability.id.clone(),
                request_id,
                output: None,
                error: Some(format!(
                    "Capacidade sem handler registrado no gateway Rust: {}",
                    capability.id
                )),
                code: None,
                approval: None,
                undo_id: None,
                duration_ms: self.elapsed_ms(started_at),
            };
        };

        let undo_slot = Arc::new(Mutex::new(Vec::new()));
        let context = CapabilityContext {
            tool: effective.clone(),
            clock: self.clock.clone(),
            ids: self.ids.clone(),
            undo_registrations: undo_slot.clone(),
            undo_ledger: Some(self.undo.clone()),
            kill_switch: Some(self.kill_switch.clone()),
            approvals: Some(self.approvals.clone()),
        };

        match handler(parsed.clone(), context).await {
            Ok(output) => {
                let registrations = std::mem::take(&mut *lock(&undo_slot));
                let mut undo_id = None;
                if !registrations.is_empty() {
                    let mut ledger = self.undo.lock().await;
                    for registration in registrations {
                        let entry = ledger.register(
                            &capability.id,
                            &effective.actor,
                            &registration.label,
                            registration.run,
                            self.clock.as_ref(),
                            self.ids.as_ref(),
                        );
                        undo_id = Some(entry.id);
                    }
                }
                let duration_ms = self.elapsed_ms(started_at);
                self.record_audit(
                    &effective.actor,
                    &capability.id,
                    &capability.namespace,
                    "executed",
                    capability.risk.as_str(),
                    format!(
                        "Executado em {duration_ms}ms | entrada={}{}",
                        crate::control_plane::approvals::summarize_input(&parsed),
                        undo_id
                            .as_deref()
                            .map(|id| format!(" | undo={id}"))
                            .unwrap_or_default()
                    ),
                );
                self.record_metric(
                    capability,
                    ExecutionStatus::Executed,
                    started_at,
                    &effective,
                );
                ToolResult {
                    ok: true,
                    status: ExecutionStatus::Executed,
                    capability_id: capability.id.clone(),
                    request_id,
                    output: Some(output),
                    error: None,
                    code: None,
                    approval: None,
                    undo_id,
                    duration_ms,
                }
            }
            Err(message) => {
                let shown: String = message.chars().take(300).collect();
                self.record_audit(
                    &effective.actor,
                    &capability.id,
                    &capability.namespace,
                    "failed",
                    capability.risk.as_str(),
                    format!(
                        "Falhou: {shown} | entrada={}",
                        crate::control_plane::approvals::summarize_input(&parsed)
                    ),
                );
                self.record_metric(capability, ExecutionStatus::Failed, started_at, &effective);
                ToolResult {
                    ok: false,
                    status: ExecutionStatus::Failed,
                    capability_id: capability.id.clone(),
                    request_id,
                    output: None,
                    error: Some(message),
                    code: None,
                    approval: None,
                    undo_id: None,
                    duration_ms: self.elapsed_ms(started_at),
                }
            }
        }
    }

    /// Decide uma aprovação (`decideApproval` do Node).
    ///
    /// `Approve` reexecuta a capacidade com o contexto ORIGINAL do solicitante
    /// (papel, autonomia e escopos preservados); o ator da decisão vira apenas
    /// o `actor` do contexto. Aprovação nunca eleva privilégios.
    pub async fn decide_approval(
        &self,
        approval_id: &str,
        action: DecisionAction,
        actor: &str,
        reason: Option<&str>,
    ) -> DecideApprovalResult {
        let Some(approval) = self.find_approval(approval_id) else {
            return DecideApprovalResult {
                ok: false,
                approval: None,
                result: None,
                error: Some("approval_not_found".to_owned()),
            };
        };
        let error_with = |code: String| DecideApprovalResult {
            ok: false,
            approval: Some(approval.clone()),
            result: None,
            error: Some(code),
        };
        if approval.consumed_at.is_some() {
            return error_with("approval_already_consumed".to_owned());
        }
        let expired = match approval_expiry_ms(&approval) {
            Some(expiry) => expiry <= self.clock.now_ms(),
            None => true,
        };
        if expired {
            return error_with("approval_expired".to_owned());
        }
        if approval.status != ApprovalStatus::Pending {
            return error_with(format!("approval_{}", approval.status.as_str()));
        }

        if action == DecisionAction::Reject {
            return match lock(&self.approvals).decide(
                approval_id,
                DecisionAction::Reject,
                actor,
                reason,
                self.clock.as_ref(),
            ) {
                Ok(updated) => {
                    self.record_audit(
                        actor,
                        "approval.reject",
                        &non_empty_or(&updated.capability_id, "approval"),
                        "rejected",
                        updated.risk.as_str(),
                        format!("Aprovação {approval_id} recusada."),
                    );
                    DecideApprovalResult {
                        ok: true,
                        approval: Some(updated),
                        result: None,
                        error: None,
                    }
                }
                Err(error) => error_with(error.code()),
            };
        }

        // Ordem do Node: capacidade existe → contexto original existe → marca.
        if self.registry.get(&approval.capability_id).is_none() {
            return error_with("capability_not_found".to_owned());
        }
        let Some(snapshot) = approval.request_context.clone() else {
            return error_with("approval_context_missing".to_owned());
        };
        let decided = match lock(&self.approvals).decide(
            approval_id,
            DecisionAction::Approve,
            actor,
            reason,
            self.clock.as_ref(),
        ) {
            Ok(updated) => updated,
            Err(error) => return error_with(error.code()),
        };

        let ctx = ToolContext {
            request_id: format!("req_{}", base36(self.clock.now_ms().max(0) as u128)),
            actor: actor.to_owned(),
            user_id: if snapshot.user_id.is_empty() {
                approval.user_id.clone()
            } else {
                snapshot.user_id.clone()
            },
            role: snapshot.role,
            source: snapshot.source,
            autonomy: snapshot.autonomy,
            scopes: snapshot.scopes.clone(),
            session_id: snapshot
                .session_id
                .clone()
                .or_else(|| approval.session_id.clone()),
            approval_id: Some(approval_id.to_owned()),
        };

        let result = self
            .invoke_capability(
                &approval.capability_id,
                Some(approval.input.clone()),
                &ctx,
                Some(approval_id),
            )
            .await;

        let execution = ApprovalExecution {
            status: result.status,
            ok: result.ok,
            duration_ms: result.duration_ms,
            undo_id: result.undo_id.clone(),
            error: result.error.clone(),
            code: result.code.clone(),
        };
        let updated = {
            let mut store = lock(&self.approvals);
            match store.get_mut(approval_id) {
                Some(item) => {
                    item.execution = Some(execution);
                    item.clone()
                }
                None => decided,
            }
        };
        DecideApprovalResult {
            ok: true,
            approval: Some(updated),
            result: Some(result),
            error: None,
        }
    }
}

/// Aplica um override de autonomia preservando a ordem de inserção do `Map`.
/// Atualiza no lugar quando já existe; `None` remove.
pub(crate) fn set_autonomy_override_value(
    overrides: &mut Vec<(String, AutonomyLevel)>,
    capability_id: &str,
    override_level: Option<AutonomyLevel>,
) {
    match override_level {
        Some(level) => match overrides
            .iter_mut()
            .find(|(known, _)| known == capability_id)
        {
            Some((_, current)) => *current = level,
            None => overrides.push((capability_id.to_owned(), level)),
        },
        None => overrides.retain(|(known, _)| known != capability_id),
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `value` se não vazio, senão `fallback` (o `||` do Node).
fn non_empty_or(value: &str, fallback: &str) -> String {
    if value.is_empty() {
        fallback.to_owned()
    } else {
        value.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::types::{ActorRole, PolicyOutcome};
    use serde_json::json;
    use std::sync::atomic::AtomicUsize;

    const T0: i64 = 1_700_000_000_000;

    fn fake_registry() -> Arc<CapabilityRegistry> {
        let manifest = json!({
            "capabilities": [
                {
                    "id": "test.read", "namespace": "test", "title": "Ler",
                    "description": "Leitura de teste.", "risk": "read",
                    "undoable": false, "requiresApproval": false,
                    "scopes": ["test:read"],
                    "inputSchema": {
                        "type": "object",
                        "properties": { "value": { "type": "string" } },
                        "required": ["value"],
                        "additionalProperties": false
                    }
                },
                {
                    "id": "test.echo", "namespace": "test", "title": "Eco",
                    "description": "Eco sem campos.", "risk": "read",
                    "undoable": false, "requiresApproval": false,
                    "scopes": ["test:read"],
                    "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
                },
                {
                    "id": "test.write", "namespace": "test", "title": "Escrever",
                    "description": "Escrita reversível.", "risk": "write",
                    "undoable": true, "requiresApproval": false,
                    "scopes": ["test:write"],
                    "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
                },
                {
                    "id": "test.danger", "namespace": "test", "title": "Perigo",
                    "description": "Destrutiva.", "risk": "destructive",
                    "undoable": false, "requiresApproval": true,
                    "scopes": ["test:write"],
                    "inputSchema": {
                        "type": "object",
                        "properties": { "alvo": { "type": "string" } },
                        "required": ["alvo"],
                        "additionalProperties": false
                    }
                },
                {
                    "id": "test.fail", "namespace": "test", "title": "Falhar",
                    "description": "Sempre falha.", "risk": "read",
                    "undoable": false, "requiresApproval": false,
                    "scopes": ["test:read"],
                    "inputSchema": { "type": "object", "properties": {} }
                },
                {
                    "id": "test.slow", "namespace": "test", "title": "Lento",
                    "description": "Excede o orçamento.", "risk": "read",
                    "undoable": false, "requiresApproval": false,
                    "scopes": ["test:read"], "latencyBudgetMs": 5,
                    "inputSchema": { "type": "object", "properties": {} }
                }
            ]
        });
        Arc::new(
            CapabilityRegistry::from_manifest_json(&manifest.to_string())
                .expect("manifesto de teste"),
        )
    }

    fn admin_ctx() -> ToolContext {
        ToolContext::new(
            ActorRole::Admin,
            AutonomyLevel::Autonomous,
            vec!["*".to_owned()],
        )
    }

    fn developer_ctx() -> ToolContext {
        ToolContext::new(
            ActorRole::Developer,
            AutonomyLevel::AskApproval,
            vec!["test:read".to_owned(), "test:write".to_owned()],
        )
    }

    struct Fixture {
        gateway: Arc<ToolGateway>,
        clock: Arc<FixedClock>,
        executed: Arc<AtomicUsize>,
        undone: Arc<AtomicUsize>,
    }

    fn fixture() -> Fixture {
        let clock = Arc::new(FixedClock::new(T0));
        let ids = Arc::new(SequentialIdSource::new(0));
        let mut gateway = ToolGateway::new(fake_registry(), clock.clone(), ids);
        let executed = Arc::new(AtomicUsize::new(0));
        let undone = Arc::new(AtomicUsize::new(0));

        let counter = executed.clone();
        gateway.register_handler(
            "test.read",
            Arc::new(move |input, _ctx| {
                counter.fetch_add(1, Ordering::SeqCst);
                Box::pin(async move { Ok(input) })
            }),
        );
        gateway.register_handler(
            "test.echo",
            Arc::new(|input, _ctx| Box::pin(async move { Ok(input) })),
        );
        let counter = executed.clone();
        gateway.register_handler(
            "test.danger",
            Arc::new(move |input, _ctx| {
                counter.fetch_add(1, Ordering::SeqCst);
                Box::pin(async move { Ok(input) })
            }),
        );
        let undo_counter = undone.clone();
        gateway.register_handler(
            "test.write",
            Arc::new(move |_input, ctx| {
                let undo_counter = undo_counter.clone();
                ctx.register_undo(UndoRegistration::new(
                    "desfazer escrita",
                    Box::new(move || {
                        let undo_counter = undo_counter.clone();
                        Box::pin(async move {
                            undo_counter.fetch_add(1, Ordering::SeqCst);
                            Ok(())
                        })
                    }),
                ));
                Box::pin(async move { Ok(json!({ "done": true })) })
            }),
        );
        gateway.register_handler(
            "test.fail",
            Arc::new(|_input, _ctx| Box::pin(async { Err("falha simulada".to_owned()) })),
        );
        let slow_clock = clock.clone();
        gateway.register_handler(
            "test.slow",
            Arc::new(move |input, _ctx| {
                slow_clock.advance(10);
                Box::pin(async move { Ok(input) })
            }),
        );
        Fixture {
            gateway: Arc::new(gateway),
            clock,
            executed,
            undone,
        }
    }

    #[tokio::test]
    async fn capacidade_desconhecida_falha() {
        let fixture = fixture();
        let result = fixture
            .gateway
            .invoke_capability("test.missing", None, &admin_ctx(), None)
            .await;
        assert!(!result.ok);
        assert_eq!(result.status, ExecutionStatus::Failed);
        assert_eq!(
            result.error.as_deref(),
            Some("Capacidade desconhecida: test.missing")
        );
    }

    #[tokio::test]
    async fn entrada_invalida_nao_chama_handler() {
        let fixture = fixture();
        let result = fixture
            .gateway
            .invoke_capability("test.read", Some(json!({})), &admin_ctx(), None)
            .await;
        assert!(!result.ok);
        assert_eq!(result.status, ExecutionStatus::Failed);
        assert_eq!(
            result.error.as_deref(),
            Some("Entrada inválida: value: Invalid input: expected string, received undefined")
        );
        assert_eq!(fixture.executed.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn leitura_executa_audita_e_mede() {
        let fixture = fixture();
        let result = fixture
            .gateway
            .invoke_capability(
                "test.read",
                Some(json!({ "value": "x", "extra": 1 })),
                &admin_ctx(),
                None,
            )
            .await;
        assert!(result.ok);
        assert_eq!(result.status, ExecutionStatus::Executed);
        // O schema removeu a chave extra.
        assert_eq!(result.output, Some(json!({ "value": "x" })));
        let audit = fixture.gateway.audit_entries(10);
        assert_eq!(audit.len(), 1);
        assert_eq!(audit[0].status, "executed");
        assert_eq!(audit[0].severity, "read");
        let metrics = fixture.gateway.metrics();
        assert_eq!(metrics.len(), 1);
        assert_eq!(metrics[0].status, ExecutionStatus::Executed);
    }

    #[tokio::test]
    async fn politica_nega_sem_escopo() {
        let fixture = fixture();
        let ctx = ToolContext::new(ActorRole::Companion, AutonomyLevel::AskApproval, Vec::new());
        let result = fixture
            .gateway
            .invoke_capability("test.write", None, &ctx, None)
            .await;
        assert!(!result.ok);
        assert_eq!(result.status, ExecutionStatus::Denied);
        assert_eq!(
            result.error.as_deref(),
            Some("Escopo insuficiente para test.write.")
        );
    }

    #[tokio::test]
    async fn kill_switch_nega_tudo_menos_a_leitura_do_estado() {
        let fixture = fixture();
        fixture.gateway.set_kill_switch(true);
        let result = fixture
            .gateway
            .invoke_capability(
                "test.read",
                Some(json!({ "value": "x" })),
                &admin_ctx(),
                None,
            )
            .await;
        assert_eq!(result.status, ExecutionStatus::Denied);
        assert_eq!(
            result.error.as_deref(),
            Some("Kill switch ativo: nenhuma ferramenta pode ser executada.")
        );
        assert_eq!(fixture.executed.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn revisao_cria_aprovacao_sem_executar() {
        let fixture = fixture();
        let result = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                None,
            )
            .await;
        assert!(result.ok);
        assert_eq!(result.status, ExecutionStatus::PendingApproval);
        let approval = result.approval.expect("aprovação devolvida");
        assert!(approval.id.starts_with("apr_"));
        assert_eq!(approval.status, ApprovalStatus::Pending);
        assert_eq!(fixture.executed.load(Ordering::SeqCst), 0);
        assert_eq!(fixture.gateway.pending_approvals().len(), 1);
    }

    #[tokio::test]
    async fn aprovacao_pendente_nunca_autoriza() {
        let fixture = fixture();
        let pending = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                None,
            )
            .await
            .approval
            .expect("aprovação");
        let result = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                Some(&pending.id),
            )
            .await;
        assert_eq!(result.status, ExecutionStatus::Denied);
        assert_eq!(
            result.code.as_deref(),
            Some("approval_pending_human_decision")
        );
        assert_eq!(fixture.executed.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn decidir_aprovar_executa_com_o_contexto_original() {
        let fixture = fixture();
        let seen: Arc<Mutex<Option<ToolContext>>> = Arc::new(Mutex::new(None));
        let slot = seen.clone();
        // Substitui o handler de test.danger para capturar o contexto.
        let mut gateway = ToolGateway::new(
            fake_registry(),
            fixture.clock.clone(),
            Arc::new(SequentialIdSource::new(0)),
        );
        gateway.register_handler(
            "test.danger",
            Arc::new(move |input, ctx| {
                let slot = slot.clone();
                slot.lock()
                    .map(|mut guard| *guard = Some(ctx.tool.clone()))
                    .ok();
                Box::pin(async move { Ok(input) })
            }),
        );
        let pending = gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                None,
            )
            .await
            .approval
            .expect("aprovação");
        let decision = gateway
            .decide_approval(&pending.id, DecisionAction::Approve, "admin", Some("ok"))
            .await;
        assert!(decision.ok, "{:?}", decision.error);
        let result = decision.result.expect("resultado da execução");
        assert_eq!(result.status, ExecutionStatus::Executed);
        let captured = seen
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
            .expect("contexto capturado");
        // Papel/autonomia/escopos do solicitante, ator da decisão.
        assert_eq!(captured.role, ActorRole::Developer);
        assert_eq!(captured.autonomy, AutonomyLevel::AskApproval);
        assert_eq!(
            captured.scopes,
            vec!["test:read".to_owned(), "test:write".to_owned()]
        );
        assert_eq!(captured.actor, "admin");
        // A aprovação foi consumida e guarda o resumo da execução.
        let stored = gateway
            .find_approval(&pending.id)
            .expect("aprovação guardada");
        assert_eq!(stored.status, ApprovalStatus::Approved);
        assert!(stored.consumed_at.is_some());
        assert_eq!(
            stored.execution.as_ref().map(|execution| execution.status),
            Some(ExecutionStatus::Executed)
        );
    }

    #[tokio::test]
    async fn aprovacao_recusada_nao_executa() {
        let fixture = fixture();
        let pending = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                None,
            )
            .await
            .approval
            .expect("aprovação");
        let decision = fixture
            .gateway
            .decide_approval(&pending.id, DecisionAction::Reject, "admin", Some("não"))
            .await;
        assert!(decision.ok);
        assert_eq!(
            decision.approval.as_ref().map(|approval| approval.status),
            Some(ApprovalStatus::Rejected)
        );
        assert_eq!(fixture.executed.load(Ordering::SeqCst), 0);
        // Recusada de novo: já decidida.
        let again = fixture
            .gateway
            .decide_approval(&pending.id, DecisionAction::Approve, "admin", None)
            .await;
        assert!(!again.ok);
        assert_eq!(again.error.as_deref(), Some("approval_rejected"));
        let audit = fixture.gateway.audit_entries(10);
        assert_eq!(audit[0].action.as_deref(), Some("approval.reject"));
        assert_eq!(audit[0].status, "rejected");
    }

    #[tokio::test]
    async fn aprovacao_expirada_e_recusada() {
        let fixture = fixture();
        let pending = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                None,
            )
            .await
            .approval
            .expect("aprovação");
        fixture.clock.advance(30 * 60 * 1000 + 1);
        let decision = fixture
            .gateway
            .decide_approval(&pending.id, DecisionAction::Approve, "admin", None)
            .await;
        assert!(!decision.ok);
        assert_eq!(decision.error.as_deref(), Some("approval_expired"));
        assert_eq!(fixture.executed.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn aprovacao_e_de_uso_unico() {
        let fixture = fixture();
        let pending = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                None,
            )
            .await
            .approval
            .expect("aprovação");
        let decision = fixture
            .gateway
            .decide_approval(&pending.id, DecisionAction::Approve, "admin", None)
            .await;
        assert!(decision.ok);
        let reuse = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer_ctx(),
                Some(&pending.id),
            )
            .await;
        assert_eq!(reuse.status, ExecutionStatus::Denied);
        assert_eq!(reuse.code.as_deref(), Some("approval_already_consumed"));
        assert_eq!(fixture.executed.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn aprovacao_vinculada_a_entrada_e_ao_dono() {
        let fixture = fixture();
        let developer = developer_ctx();

        // Entrada diferente da aprovada.
        let pending = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer,
                None,
            )
            .await
            .approval
            .expect("aprovação");
        {
            // Como o teste do Node, marca a aprovação à mão (sem executar).
            let mut store = lock(&fixture.gateway.approvals);
            if let Some(item) = store.get_mut(&pending.id) {
                item.status = ApprovalStatus::Approved;
            }
        }
        let mismatch = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "b" })),
                &developer,
                Some(&pending.id),
            )
            .await;
        assert_eq!(mismatch.status, ExecutionStatus::Denied);
        assert_eq!(mismatch.code.as_deref(), Some("approval_input_mismatch"));

        // Dono diferente do solicitante original.
        let pending2 = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &developer,
                None,
            )
            .await
            .approval
            .expect("aprovação");
        {
            let mut store = lock(&fixture.gateway.approvals);
            if let Some(item) = store.get_mut(&pending2.id) {
                item.status = ApprovalStatus::Approved;
            }
        }
        let mut other_ctx = developer_ctx();
        other_ctx.user_id = "outro_usuario".to_owned();
        let owner_mismatch = fixture
            .gateway
            .invoke_capability(
                "test.danger",
                Some(json!({ "alvo": "a" })),
                &other_ctx,
                Some(&pending2.id),
            )
            .await;
        assert_eq!(owner_mismatch.status, ExecutionStatus::Denied);
        assert_eq!(
            owner_mismatch.code.as_deref(),
            Some("approval_owner_mismatch")
        );
    }

    #[tokio::test]
    async fn handler_falhando_devolve_failed() {
        let fixture = fixture();
        let result = fixture
            .gateway
            .invoke_capability("test.fail", None, &admin_ctx(), None)
            .await;
        assert!(!result.ok);
        assert_eq!(result.status, ExecutionStatus::Failed);
        assert_eq!(result.error.as_deref(), Some("falha simulada"));
        assert_eq!(fixture.gateway.audit_entries(1)[0].status, "failed");
        assert_eq!(fixture.gateway.metrics()[0].status, ExecutionStatus::Failed);
    }

    #[tokio::test]
    async fn escrita_registra_undo_e_desfaz_uma_vez() {
        let fixture = fixture();
        let ctx = ToolContext::new(
            ActorRole::Developer,
            AutonomyLevel::AskApproval,
            vec!["test:write".to_owned()],
        );
        let result = fixture
            .gateway
            .invoke_capability("test.write", None, &ctx, None)
            .await;
        assert!(result.ok);
        let undo_id = result.undo_id.expect("undo registrado");
        assert_eq!(fixture.gateway.list_undo(10).await.len(), 1);
        let outcome = fixture.gateway.perform_undo(&undo_id).await;
        assert!(outcome.ok, "{:?}", outcome.error);
        assert_eq!(fixture.undone.load(Ordering::SeqCst), 1);
        let again = fixture.gateway.perform_undo(&undo_id).await;
        assert!(!again.ok);
        assert_eq!(again.error.as_deref(), Some("already_undone"));
        assert_eq!(fixture.undone.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn metrica_marca_orcamento_de_latencia_excedido() {
        let fixture = fixture();
        let result = fixture
            .gateway
            .invoke_capability("test.slow", None, &admin_ctx(), None)
            .await;
        assert!(result.ok);
        assert_eq!(result.duration_ms, 10);
        let metric = fixture
            .gateway
            .metrics()
            .into_iter()
            .next()
            .expect("métrica");
        assert_eq!(metric.budget_ms, Some(5));
        assert_eq!(metric.budget_exceeded, Some(true));
        assert_eq!(metric.duration_ms, 10);
    }

    #[test]
    fn politica_das_capabilities_falsas_e_estavel() {
        // Garante que o cenário de teste realmente exercita allow/deny/review.
        let registry = fake_registry();
        let write = registry.get("test.write").expect("test.write");
        let capability = PolicyCapability::from(write);
        let admin = admin_ctx();
        let decision = evaluate_policy(
            PolicyInput {
                capability: &capability,
                ctx: &admin,
                input: &json!({}),
            },
            PolicyOptions::default(),
        );
        assert_eq!(decision.outcome, PolicyOutcome::Allow);
        let danger = registry.get("test.danger").expect("test.danger");
        let capability = PolicyCapability::from(danger);
        let decision = evaluate_policy(
            PolicyInput {
                capability: &capability,
                ctx: &admin,
                input: &json!({ "alvo": "a" }),
            },
            PolicyOptions::default(),
        );
        assert_eq!(decision.outcome, PolicyOutcome::Review);
    }
}
