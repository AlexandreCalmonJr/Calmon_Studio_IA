//! Domínios de capacidades migrados do Node (fatia 3e do ADR-017).
//!
//! Cada domínio migra inteiro: os handlers de um namespace são registrados
//! juntos no [`ToolGateway`] e o estado em memória que o Node guardava em
//! módulos globais (`controlPlaneState`, `serverState`) é devolvido como valor
//! compartilhado, sem variável estática.

pub mod agents;
pub mod app_builder;
pub mod backend;
pub mod context;
pub mod creative;
pub mod design;
pub mod governance;
pub mod knowledge;
pub mod live;
pub mod media;
pub mod memory;
pub mod navigation;
pub mod observability;
pub mod persistence;
pub mod proactivity;
pub mod qa;
pub mod studio_modules;
pub mod system;
#[cfg(test)]
pub(crate) mod test_utils;
pub mod text;
pub mod workflows;

use std::sync::{Arc, Mutex};

use crate::control_plane::gateway::ToolGateway;
use crate::writer::DomainWriter;

/// Escritores sob lease injetados nos domínios que persistem no SQLite.
#[derive(Debug, Clone, Default)]
pub struct DomainWriters {
    /// Escritor do domínio `studios` (`app_builder` e `backend`).
    pub studios: Option<Arc<DomainWriter>>,
    /// Escritor do domínio `workflows`.
    pub workflows: Option<Arc<DomainWriter>>,
}

/// Estado em memória dos primeiros domínios migrados.
#[derive(Debug, Clone)]
pub struct FirstDomainState {
    /// Navegação do Studio (`controlPlaneState.navigation`).
    pub navigation: Arc<Mutex<navigation::NavigationState>>,
    /// Modo, contadores e início do processo (`serverState` parcial).
    pub system: Arc<Mutex<system::SystemState>>,
    /// Recortes de tela redigidos (`contextService.snapshots`).
    pub context: Arc<context::ContextService>,
    /// Memórias de sessão e resumos (`controlPlaneState.sessionMemory` +
    /// `memorySummarizer.cache`).
    pub memory: Arc<Mutex<memory::MemoryState>>,
    /// Sessões de voz do Modo Live (`controlPlaneState.liveSessions`).
    pub live: Arc<Mutex<live::LiveState>>,
    /// Preferências e fila de sugestões proativas.
    pub proactivity: Arc<Mutex<proactivity::ProactivityState>>,
    /// Catálogo de agentes (`agents_list` + `agent_versions`).
    pub agents: agents::AgentsDomainState,
    /// Jobs criativos e artefatos (`controlPlaneState.creativeJobs`/`artifacts`).
    pub creative: Arc<Mutex<creative::CreativeState>>,
    /// Token sets de design (`controlPlaneState.designTokens`).
    pub design: Arc<Mutex<design::DesignState>>,
    /// Conhecimento salvo (`controlPlaneState.knowledge`).
    pub knowledge: Arc<Mutex<knowledge::KnowledgeState>>,
    /// Estado de mídia (`controlPlaneState.media`).
    pub media: Arc<Mutex<media::MediaState>>,
    /// Execuções de QA (`controlPlaneState.qaRuns`).
    pub qa: Arc<Mutex<qa::QaState>>,
    /// Builds de apps (`controlPlaneState.appBuilds` em memória) e estado do
    /// construtor de apps.
    pub app_builder: app_builder::AppBuilderDomainState,
}

/// Registra todos os domínios de capacidades migrados no gateway.
///
/// A ordem de registro não altera o registro de capabilities (o manifesto
/// embutido é a fonte), mas garante que `studio.design` escreva os artefatos
/// no mesmo estado de `studio.creative` e que `metrics.read`/`regression.read`
/// leiam os mesmos handles de métricas, aprovações e execuções de QA.
pub fn register(
    gateway: &mut ToolGateway,
    agents: agents::AgentsDomainState,
    writers: DomainWriters,
) -> FirstDomainState {
    let db_path = agents.db_path.clone();
    let navigation_state = navigation::register(gateway);
    let system_state = system::register(gateway);
    let context_state = context::register(gateway);
    let memory_state = memory::register(gateway);
    let live_state = live::register(gateway);
    let proactivity_state = proactivity::register(gateway);
    let creative_state = creative::register(gateway, Some(db_path.clone()));
    let design_state = design::register(gateway, Some(creative_state.clone()));
    let knowledge_state = knowledge::register(gateway);
    let media_state = media::register(gateway);
    let qa_state = qa::register(gateway, db_path.clone());
    governance::register(gateway, db_path.clone());
    observability::register(gateway, db_path.clone(), qa_state.clone());
    let app_builder_state = app_builder::register(
        gateway,
        app_builder::AppBuilderDomainState::new(db_path.clone(), writers.studios.clone()),
    );
    backend::register(
        gateway,
        backend::BackendDomainState::new(db_path.clone(), writers.studios),
    );
    workflows::register(
        gateway,
        workflows::WorkflowsDomainState::new(db_path.clone(), writers.workflows),
    );
    let agents_state = agents::register(gateway, agents);
    FirstDomainState {
        navigation: navigation_state,
        system: system_state,
        context: context_state,
        memory: memory_state,
        live: live_state,
        proactivity: proactivity_state,
        agents: agents_state,
        creative: creative_state,
        design: design_state,
        knowledge: knowledge_state,
        media: media_state,
        qa: qa_state,
        app_builder: app_builder_state,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::approvals::DecisionAction;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::registry::CapabilityRegistry;
    use crate::control_plane::types::{
        ActorRole, AutonomyLevel, ExecutionStatus, ToolContext, ToolResult, ToolSource,
    };
    use serde::Deserialize;
    use serde_json::Value;
    use std::sync::MutexGuard;

    const GOLDEN: &str =
        include_str!("../../../tests/golden/domains_navigation_system.golden.json");

    const T0: i64 = 1_700_000_000_000;

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn admin_ctx() -> ToolContext {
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

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenCase {
        capability_id: String,
        setup: Setup,
        input: Value,
        status: String,
        ok: bool,
        output: Value,
        error: Option<String>,
        code: Option<String>,
        state_after: StateCapture,
        undo_after: Option<UndoCapture>,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Setup {
        navigation: NavigationSetup,
        kill_switch_active: bool,
        performance_mode: String,
        prior_invocations: Vec<PriorInvocation>,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct NavigationSetup {
        active_module: Option<String>,
        history: Vec<String>,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PriorInvocation {
        capability_id: String,
        input: Value,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct StateCapture {
        active_module: Option<String>,
        history: Vec<String>,
        kill_switch_active: bool,
        performance_mode: String,
        undo: Vec<UndoEntryCapture>,
        latest_context: Option<ContextView>,
        session_memory: std::collections::BTreeMap<String, Vec<MemoryRecordView>>,
        summaries: std::collections::BTreeMap<String, SummaryView>,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct ContextView {
        app: String,
        window_title: String,
        text: String,
        pii_found: Vec<String>,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    struct MemoryRecordView {
        key: String,
        value: String,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct SummaryView {
        summary: String,
        turn_count: usize,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct UndoEntryCapture {
        capability_id: String,
        label: String,
        undone: bool,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct UndoCapture {
        ok: bool,
        error: Option<String>,
        state: StateCapture,
    }

    /// Remove os campos voláteis combinados com o gerador do golden.
    fn normalize_output(mut output: Value) -> Value {
        if let Some(object) = output.as_object_mut() {
            for key in ["uptime_seconds", "id", "createdAt", "updated_at"] {
                object.remove(key);
            }
            if let Some(entry) = object.get_mut("entry").and_then(Value::as_object_mut) {
                entry.remove("id");
                entry.remove("createdAt");
                entry.remove("undoneAt");
            }
            if let Some(snapshot) = object.get_mut("snapshot").and_then(Value::as_object_mut) {
                snapshot.remove("id");
                snapshot.remove("createdAt");
            }
            if let Some(memories) = object.get_mut("memories").and_then(Value::as_array_mut) {
                for memory in memories {
                    if let Some(memory) = memory.as_object_mut() {
                        memory.remove("updated_at");
                    }
                }
            }
        }
        output
    }

    async fn capture(gateway: &ToolGateway, domains: &FirstDomainState) -> StateCapture {
        let (active_module, history) = {
            let navigation = lock(&domains.navigation);
            (navigation.active_module.clone(), navigation.history.clone())
        };
        let performance_mode = lock(&domains.system).performance_mode.clone();
        let undo = gateway
            .list_undo(100)
            .await
            .into_iter()
            .map(|entry| UndoEntryCapture {
                capability_id: entry.capability_id,
                label: entry.label,
                undone: entry.undone_at.is_some(),
            })
            .collect();
        StateCapture {
            active_module,
            history,
            kill_switch_active: gateway.kill_switch_active(),
            performance_mode,
            undo,
            latest_context: domains
                .context
                .latest("tester")
                .map(|snapshot| ContextView {
                    app: snapshot.app,
                    window_title: snapshot.window_title,
                    text: snapshot.text,
                    pii_found: snapshot.pii_found,
                }),
            session_memory: {
                let memory = lock(&domains.memory);
                memory
                    .sessions
                    .iter()
                    .map(|(key, list)| {
                        (
                            key.clone(),
                            list.iter()
                                .map(|record| MemoryRecordView {
                                    key: record.key.clone(),
                                    value: record.value.clone(),
                                })
                                .collect(),
                        )
                    })
                    .collect()
            },
            summaries: {
                let memory = lock(&domains.memory);
                memory
                    .summaries
                    .values()
                    .map(|summary| {
                        (
                            summary.session_id.clone(),
                            SummaryView {
                                summary: summary.summary.clone(),
                                turn_count: summary.turn_count,
                            },
                        )
                    })
                    .collect()
            },
        }
    }

    /// Invoca e, se a política pediu revisão, aprova como o teste do Node.
    async fn invoke_auto(
        gateway: &ToolGateway,
        capability_id: &str,
        input: Value,
        ctx: &ToolContext,
    ) -> ToolResult {
        let result = gateway
            .invoke_capability(capability_id, Some(input), ctx, None)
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

    fn new_gateway() -> (Arc<ToolGateway>, FirstDomainState) {
        let registry = Arc::new(CapabilityRegistry::embedded().clone());
        let clock = Arc::new(FixedClock::new(T0));
        let ids = Arc::new(SequentialIdSource::new(0));
        let mut gateway = ToolGateway::new(registry, clock, ids);
        let domains = register(
            &mut gateway,
            agents::AgentsDomainState {
                db_path: std::path::PathBuf::from("./.calmon-brain/brain.db"),
                writer: None,
            },
            DomainWriters::default(),
        );
        (Arc::new(gateway), domains)
    }

    #[tokio::test]
    async fn paridade_com_o_gateway_do_node() {
        let cases: Vec<GoldenCase> =
            serde_json::from_str(GOLDEN).expect("golden de domínios válido");
        assert_eq!(cases.len(), 52);
        for case in cases {
            let (gateway, domains) = new_gateway();
            {
                let mut navigation = lock(&domains.navigation);
                navigation.active_module = case.setup.navigation.active_module.clone();
                navigation.history = case.setup.navigation.history.clone();
                navigation.updated_at = String::new();
            }
            gateway.set_kill_switch(case.setup.kill_switch_active);
            lock(&domains.system).performance_mode = case.setup.performance_mode.clone();

            let ctx = admin_ctx();
            for prior in &case.setup.prior_invocations {
                invoke_auto(&gateway, &prior.capability_id, prior.input.clone(), &ctx).await;
            }

            let result = invoke_auto(&gateway, &case.capability_id, case.input.clone(), &ctx).await;
            assert_eq!(
                result.status.as_str(),
                case.status,
                "status de {} com {:?}",
                case.capability_id,
                case.input
            );
            assert_eq!(result.ok, case.ok, "ok de {}", case.capability_id);
            assert_eq!(
                normalize_output(result.output.clone().unwrap_or(Value::Null)),
                case.output,
                "output de {} com {:?}",
                case.capability_id,
                case.input
            );
            assert_eq!(result.error, case.error, "error de {}", case.capability_id);
            assert_eq!(result.code, case.code, "code de {}", case.capability_id);
            assert_eq!(
                capture(&gateway, &domains).await,
                case.state_after,
                "estado após {}",
                case.capability_id
            );

            match (&case.undo_after, result.undo_id.clone()) {
                (Some(expected), Some(undo_id)) => {
                    let outcome = gateway.perform_undo(&undo_id).await;
                    let captured = UndoCapture {
                        ok: outcome.ok,
                        error: outcome.error,
                        state: capture(&gateway, &domains).await,
                    };
                    assert_eq!(&captured, expected, "undo de {}", case.capability_id);
                }
                (None, None) => {}
                (expected, undo_id) => {
                    panic!(
                        "undo divergente em {}: golden={expected:?} rust={undo_id:?}",
                        case.capability_id
                    );
                }
            }
        }
    }
}
