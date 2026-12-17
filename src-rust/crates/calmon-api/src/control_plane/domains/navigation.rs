//! Capacidades de navegação do Studio (fatia 3e do ADR-017).
//!
//! Porte de `server/control-plane/capabilities/navigation.ts`:
//! `studio.navigation.list`, `open`, `focus`, `close`, `back` e `deep_link`.
//!
//! O estado `controlPlaneState.navigation` do Node vira [`NavigationState`],
//! protegido por `Mutex` e compartilhado pelos handlers. Cada escrita registra a
//! operação inversa no ledger de undo do gateway, exatamente como
//! `ctx.registerUndo` no Node. `updated_at` é volátil e começa vazio no Rust até
//! a primeira escrita (o Node o inicializa com `nowIso()` no boot).

use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::{json, Value};

use crate::control_plane::domains::studio_modules;
use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};

/// Profundidade máxima do histórico (`slice(-30)` do Node).
pub const MAX_HISTORY: usize = 30;

/// Estado de navegação do Studio (`controlPlaneState.navigation`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NavigationState {
    /// Módulo aberto, se houver.
    pub active_module: Option<String>,
    /// Pilha de módulos anteriores (mais antigo primeiro).
    pub history: Vec<String>,
    /// ISO-8601 da última escrita; vazio até a primeira.
    pub updated_at: String,
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Registra os seis handlers no gateway e devolve o estado criado.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<NavigationState>> {
    let state = Arc::new(Mutex::new(NavigationState::default()));

    let s = state.clone();
    gateway.register_handler(
        "studio.navigation.list",
        Arc::new(move |_input, _ctx| {
            let s = s.clone();
            Box::pin(async move { list(&s) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.navigation.open",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { open_module(&s, &ctx, &input, None) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.navigation.focus",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { open_module(&s, &ctx, &input, Some(true)) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.navigation.close",
        Arc::new(move |_input, ctx| {
            let s = s.clone();
            Box::pin(async move { close(&s, &ctx) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.navigation.back",
        Arc::new(move |_input, ctx| {
            let s = s.clone();
            Box::pin(async move { back(&s, &ctx) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.navigation.deep_link",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { deep_link(&s, &ctx, &input) })
        }),
    );

    state
}

/// `studio.navigation.list`: catálogo estático + módulo ativo.
fn list(state: &Mutex<NavigationState>) -> Result<Value, String> {
    let state = lock(state);
    let modules = studio_modules::STUDIO_MODULES
        .iter()
        .map(|module| {
            json!({
                "id": module.id,
                "label": module.label,
                "groupId": module.group_id,
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "active_module": state.active_module,
        "modules": modules,
    }))
}

/// Abre um módulo (`openModule`), opcionalmente forçando foco.
///
/// `force_focus` `None` respeita `input.focus` (padrão `true`, só `false`
/// desativa); `Some(true)` é o `focus` das capacidades `focus`/`deep_link`.
fn open_module(
    state: &Arc<Mutex<NavigationState>>,
    ctx: &CapabilityContext,
    input: &Value,
    force_focus: Option<bool>,
) -> Result<Value, String> {
    let module_id = input
        .get("module_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let Some(module) = studio_modules::get(&module_id) else {
        return Err(format!("Módulo inválido: {module_id}"));
    };
    let label = module.label.to_owned();

    let previous = {
        let mut state = lock(state);
        let previous = state.active_module.clone();
        state.active_module = Some(module_id.clone());
        if let Some(previous) = &previous {
            state.history.push(previous.clone());
            let excess = state.history.len().saturating_sub(MAX_HISTORY);
            if excess > 0 {
                state.history.drain(..excess);
            }
        }
        state.updated_at = ctx.now_iso();
        previous
    };

    let focused =
        force_focus.unwrap_or_else(|| input.get("focus").and_then(Value::as_bool) != Some(false));

    let undo_state = state.clone();
    let clock = ctx.clock.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Fechar {label}"),
        Box::new(move || {
            let state = undo_state.clone();
            let clock = clock.clone();
            let previous = previous.clone();
            Box::pin(async move {
                let mut state = lock(&state);
                state.active_module = previous;
                state.updated_at = clock.now_iso();
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "active_module": module_id,
        "label": label,
        "focused": focused,
    }))
}

/// `studio.navigation.close`: fecha o módulo ativo preservando o histórico.
fn close(state: &Arc<Mutex<NavigationState>>, ctx: &CapabilityContext) -> Result<Value, String> {
    let previous = {
        let mut state = lock(state);
        let previous = state.active_module.take();
        state.updated_at = ctx.now_iso();
        previous
    };

    let undo_state = state.clone();
    let clock = ctx.clock.clone();
    let undo_previous = previous.clone();
    ctx.register_undo(UndoRegistration::new(
        "Reabrir módulo fechado",
        Box::new(move || {
            let state = undo_state.clone();
            let clock = clock.clone();
            let previous = undo_previous.clone();
            Box::pin(async move {
                let mut state = lock(&state);
                state.active_module = previous;
                state.updated_at = clock.now_iso();
                Ok(())
            })
        }),
    ));

    Ok(json!({ "closed": previous }))
}

/// `studio.navigation.back`: volta um item do histórico.
fn back(state: &Arc<Mutex<NavigationState>>, ctx: &CapabilityContext) -> Result<Value, String> {
    let (previous, next, post_pop_history) = {
        let mut state = lock(state);
        let previous = state.active_module.clone();
        let next = state.history.pop();
        state.active_module = next.clone();
        state.updated_at = ctx.now_iso();
        (previous, next, state.history.clone())
    };

    let undo_state = state.clone();
    let clock = ctx.clock.clone();
    ctx.register_undo(UndoRegistration::new(
        "Refazer navegação",
        Box::new(move || {
            let state = undo_state.clone();
            let clock = clock.clone();
            let previous = previous.clone();
            let history = post_pop_history.clone();
            Box::pin(async move {
                let mut state = lock(&state);
                state.active_module = previous.clone();
                if let Some(previous) = previous {
                    state.history = history;
                    state.history.push(previous);
                }
                state.updated_at = clock.now_iso();
                Ok(())
            })
        }),
    ));

    Ok(json!({ "active_module": next }))
}

/// `studio.navigation.deep_link`: abre com foco e anexa os parâmetros.
fn deep_link(
    state: &Arc<Mutex<NavigationState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let mut output = open_module(state, ctx, input, Some(true))?;
    let params = match input.get("params") {
        Some(Value::Null) | None => json!({}),
        Some(params) => params.clone(),
    };
    if let Some(object) = output.as_object_mut() {
        object.insert("params".to_owned(), params);
    }
    Ok(output)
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
    fn abre_fecha_e_volta_preservando_historico() {
        let state = Arc::new(Mutex::new(NavigationState::default()));
        let ctx = context();

        let opened = open_module(&state, &ctx, &json!({ "module_id": "design" }), None)
            .expect("módulo válido");
        assert_eq!(opened["active_module"], "design");
        assert_eq!(opened["label"], "Design Studio");
        assert_eq!(opened["focused"], true);

        let opened = open_module(&state, &ctx, &json!({ "module_id": "agents" }), None)
            .expect("módulo válido");
        assert_eq!(opened["active_module"], "agents");
        assert_eq!(lock(&state).history, vec!["design".to_owned()]);

        let back_out = back(&state, &ctx).expect("volta");
        assert_eq!(back_out["active_module"], "design");
        assert_eq!(lock(&state).active_module.as_deref(), Some("design"));

        let closed = close(&state, &ctx).expect("fecha");
        assert_eq!(closed["closed"], "design");
        assert!(lock(&state).active_module.is_none());
    }

    #[test]
    fn modulo_invalido_falha_sem_mudar_estado() {
        let state = Arc::new(Mutex::new(NavigationState::default()));
        let ctx = context();
        let error = open_module(&state, &ctx, &json!({ "module_id": "nao_existe" }), None)
            .expect_err("módulo inválido");
        assert_eq!(error, "Módulo inválido: nao_existe");
        assert!(lock(&state).active_module.is_none());
        assert!(ctx.take_undo_registrations().is_empty());
    }

    #[test]
    fn foco_falso_e_respeitado_apenas_no_open() {
        let state = Arc::new(Mutex::new(NavigationState::default()));
        let ctx = context();
        let opened = open_module(
            &state,
            &ctx,
            &json!({ "module_id": "chat", "focus": false }),
            None,
        )
        .expect("módulo válido");
        assert_eq!(opened["focused"], false);
        let focused = open_module(&state, &ctx, &json!({ "module_id": "chat" }), Some(true))
            .expect("módulo válido");
        assert_eq!(focused["focused"], true);
    }

    #[test]
    fn historico_e_limitado_a_30() {
        let state = Arc::new(Mutex::new(NavigationState::default()));
        let ctx = context();
        for index in 0..35 {
            let module =
                studio_modules::STUDIO_MODULES[index % studio_modules::STUDIO_MODULES.len()];
            open_module(&state, &ctx, &json!({ "module_id": module.id }), None).expect("abre");
        }
        assert_eq!(lock(&state).history.len(), MAX_HISTORY);
    }

    #[test]
    fn undo_reabre_o_modulo_anterior() {
        let state = Arc::new(Mutex::new(NavigationState::default()));
        let ctx = context();
        open_module(&state, &ctx, &json!({ "module_id": "design" }), None).expect("abre");
        open_module(&state, &ctx, &json!({ "module_id": "agents" }), None).expect("abre");
        let registrations = ctx.take_undo_registrations();
        assert_eq!(registrations.len(), 2);
        let action = registrations.last().expect("undo do segundo open");
        assert_eq!(action.label, "Fechar Central de Agentes");
        // Fora do ledger, executa o futuro diretamente (teste determinístico).
        let runtime = tokio::runtime::Runtime::new().expect("runtime");
        runtime.block_on(async {
            let future = (action.run)();
            future.await.expect("undo ok");
        });
        assert_eq!(lock(&state).active_module.as_deref(), Some("design"));
    }
}
