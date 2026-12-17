//! Capacidades de sistema do Studio (fatia 3e do ADR-017).
//!
//! Porte de `server/control-plane/capabilities/system.ts`:
//! `studio.system.status`, `kill_switch`, `undo` e `set_mode`.
//!
//! O estado que o Node guarda em `serverState` e módulos globais vira:
//! [`SystemState`] (`performanceModeState`, contadores e início do processo),
//! o kill switch do gateway (compartilhado via [`CapabilityContext`]) e o
//! ledger de undo acessado pelo contexto. Nada de variável estática.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::{json, Value};

use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};

/// Estado do domínio `studio.system` (o que o Node lê de `serverState`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemState {
    /// `serverState.networkIsolated`.
    pub network_isolated: bool,
    /// `serverState.performanceModeState.mode` (`balanced` no boot).
    pub performance_mode: String,
    /// `serverState.agentsList.length`.
    pub agents: usize,
    /// `serverState.savedWorkflows.length`.
    pub workflows: usize,
    /// Início do processo em ms desde a epoch, para `uptime_seconds`.
    pub started_at_ms: i64,
}

impl Default for SystemState {
    fn default() -> Self {
        Self {
            network_isolated: false,
            performance_mode: "balanced".to_owned(),
            agents: 0,
            workflows: 0,
            started_at_ms: 0,
        }
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Registra os quatro handlers no gateway e devolve o estado criado.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<SystemState>> {
    let state = Arc::new(Mutex::new(SystemState::default()));

    let s = state.clone();
    gateway.register_handler(
        "studio.system.status",
        Arc::new(move |_input, ctx| {
            let s = s.clone();
            Box::pin(async move { status(&s, &ctx) })
        }),
    );

    gateway.register_handler(
        "studio.system.kill_switch",
        Arc::new(move |input, ctx| Box::pin(async move { kill_switch(&ctx, &input) })),
    );

    gateway.register_handler(
        "studio.system.undo",
        Arc::new(move |input, ctx| Box::pin(async move { undo(&ctx, &input).await })),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.system.set_mode",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { set_mode(&s, &ctx, &input) })
        }),
    );

    state
}

/// `studio.system.status`: uptime, contenção, modo e contagens.
fn status(state: &Mutex<SystemState>, ctx: &CapabilityContext) -> Result<Value, String> {
    let state = lock(state);
    let uptime_seconds = ctx.now_ms().saturating_sub(state.started_at_ms).max(0) / 1_000;
    Ok(json!({
        "uptime_seconds": uptime_seconds,
        "kill_switch_active": ctx.kill_switch_active().unwrap_or(false),
        "network_isolated": state.network_isolated,
        "performance_mode": state.performance_mode,
        "agents": state.agents,
        "workflows": state.workflows,
        "pending_approvals": ctx.pending_approvals().unwrap_or(0),
    }))
}

/// `studio.system.kill_switch`: liga/desliga a contenção global.
///
/// O input já passou pelo schema (`active` booleano); uma chamada direta fora
/// do gateway trata valor ausente como `false`, como `Boolean(undefined)`.
fn kill_switch(ctx: &CapabilityContext, input: &Value) -> Result<Value, String> {
    let previous = ctx.kill_switch_active().unwrap_or(false);
    let active = input
        .get("active")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    ctx.set_kill_switch(active);

    let handle = ctx.kill_switch_handle();
    ctx.register_undo(UndoRegistration::new(
        format!(
            "Restaurar kill switch ({})",
            if previous { "ativo" } else { "inativo" }
        ),
        Box::new(move || {
            let handle = handle.clone();
            Box::pin(async move {
                if let Some(flag) = handle {
                    flag.store(previous, Ordering::SeqCst);
                }
                Ok(())
            })
        }),
    ));

    let reason = input
        .get("reason")
        .and_then(Value::as_str)
        .filter(|reason| !reason.is_empty())
        .map(Value::from)
        .unwrap_or(Value::Null);
    Ok(json!({
        "kill_switch_active": active,
        "reason": reason,
    }))
}

/// `studio.system.undo`: desfaz uma entrada específica ou a mais recente.
async fn undo(ctx: &CapabilityContext, input: &Value) -> Result<Value, String> {
    let id = input
        .get("undo_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty());
    match ctx.perform_undo(id).await {
        Some(outcome) => {
            serde_json::to_value(outcome).map_err(|error| format!("undo não serializável: {error}"))
        }
        None => Err("Ledger de undo indisponível neste contexto.".to_owned()),
    }
}

/// `studio.system.set_mode`: alterna o modo de performance.
fn set_mode(
    state: &Arc<Mutex<SystemState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let mode = input
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("balanced")
        .to_owned();
    let previous = {
        let mut state = lock(state);
        let previous = state.performance_mode.clone();
        state.performance_mode = mode.clone();
        previous
    };

    let undo_state = state.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Restaurar modo {previous}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let previous = previous.clone();
            Box::pin(async move {
                lock(&undo_state).performance_mode = previous;
                Ok(())
            })
        }),
    ));

    Ok(json!({ "mode": mode }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::types::{ActorRole, AutonomyLevel, ToolContext};

    const T0: i64 = 1_700_000_000_000;

    fn context() -> CapabilityContext {
        CapabilityContext::new(
            ToolContext::new(
                ActorRole::Admin,
                AutonomyLevel::Autonomous,
                vec!["*".to_owned()],
            ),
            Arc::new(FixedClock::new(T0)),
            Arc::new(SequentialIdSource::new(0)),
        )
    }

    #[test]
    fn status_usa_estado_e_relogio_injetados() {
        let state = Arc::new(Mutex::new(SystemState {
            performance_mode: "eco".to_owned(),
            agents: 4,
            workflows: 2,
            started_at_ms: T0 - 12_500,
            ..SystemState::default()
        }));
        let output = status(&state, &context()).expect("status");
        assert_eq!(output["uptime_seconds"], 12);
        assert_eq!(output["performance_mode"], "eco");
        assert_eq!(output["agents"], 4);
        assert_eq!(output["workflows"], 2);
        assert_eq!(output["kill_switch_active"], false);
        assert_eq!(output["pending_approvals"], 0);
    }

    #[test]
    fn set_mode_troca_e_registra_undo() {
        let state = Arc::new(Mutex::new(SystemState::default()));
        let ctx = context();
        let output = set_mode(&state, &ctx, &json!({ "mode": "performance" })).expect("modo");
        assert_eq!(output["mode"], "performance");
        assert_eq!(lock(&state).performance_mode, "performance");
        let registrations = ctx.take_undo_registrations();
        assert_eq!(registrations[0].label, "Restaurar modo balanced");
    }

    #[test]
    fn kill_switch_sem_gateway_nao_entra_em_panico() {
        let ctx = context();
        let output = kill_switch(&ctx, &json!({ "active": true })).expect("kill switch");
        assert_eq!(output["kill_switch_active"], true);
        assert_eq!(output["reason"], Value::Null);
        let registrations = ctx.take_undo_registrations();
        assert_eq!(registrations[0].label, "Restaurar kill switch (inativo)");
    }
}
