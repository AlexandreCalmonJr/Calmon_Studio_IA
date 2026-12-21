//! Registro das execuções de fluxo ativas no processo.
//!
//! Porte do `activeWorkflowRuns` de `server/workflows/workflowRunner.ts`: um
//! mapa `workflow_id → { cancelled }` que a rota
//! `POST /workflows/:id/cancel` usa para sinalizar a parada entre um nó e
//! outro. O `finally` do Node (`activeWorkflowRuns.delete`) vira o `Drop` de
//! [`ActiveWorkflowRun`], então a entrada some mesmo em erro.
//!
//! O Node apaga a entrada incondicionalmente no fim; aqui o guard só remove a
//! própria entrada, para que o término de um run não apague o cancelamento de
//! outro run sobreposto do mesmo fluxo (diferença declarada: correção da
//! corrida do `Map` global, sem mudar o comportamento observável comum).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Execuções ativas por id de fluxo (uma por fluxo, como o `Map` do Node).
#[derive(Debug, Default)]
pub struct ActiveWorkflowRuns {
    runs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl ActiveWorkflowRuns {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registra a execução do fluxo; o guard remove a entrada no `Drop`.
    ///
    /// Um segundo run do mesmo fluxo substitui o primeiro, como o
    /// `activeWorkflowRuns.set` do Node.
    pub fn begin(self: &Arc<Self>, workflow_id: &str) -> ActiveWorkflowRun {
        let cancelled = Arc::new(AtomicBool::new(false));
        if let Ok(mut runs) = self.runs.lock() {
            runs.insert(workflow_id.to_owned(), cancelled.clone());
        }
        ActiveWorkflowRun {
            workflow_id: workflow_id.to_owned(),
            cancelled,
            registry: self.clone(),
        }
    }

    /// `requestWorkflowCancellation`: marca a execução ativa e diz se havia uma.
    pub fn request_cancel(&self, workflow_id: &str) -> bool {
        let flag = self
            .runs
            .lock()
            .ok()
            .and_then(|runs| runs.get(workflow_id).cloned());
        match flag {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    /// `isWorkflowRunning`.
    pub fn is_running(&self, workflow_id: &str) -> bool {
        self.runs
            .lock()
            .map(|runs| runs.contains_key(workflow_id))
            .unwrap_or(false)
    }
}

/// Guarda de uma execução ativa: enquanto viver, o fluxo aparece no registro.
#[derive(Debug)]
pub struct ActiveWorkflowRun {
    workflow_id: String,
    cancelled: Arc<AtomicBool>,
    registry: Arc<ActiveWorkflowRuns>,
}

impl ActiveWorkflowRun {
    /// Marcado por [`ActiveWorkflowRuns::request_cancel`] (o run checa entre
    /// nós, como o `if (runState.cancelled) break` do Node).
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

impl Drop for ActiveWorkflowRun {
    fn drop(&mut self) {
        if let Ok(mut runs) = self.registry.runs.lock() {
            let is_own = runs
                .get(&self.workflow_id)
                .map(|flag| Arc::ptr_eq(flag, &self.cancelled))
                .unwrap_or(false);
            if is_own {
                runs.remove(&self.workflow_id);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ActiveWorkflowRuns;
    use std::sync::Arc;

    #[test]
    fn begin_marca_ocupado_e_drop_limpa() {
        let registry = Arc::new(ActiveWorkflowRuns::new());
        assert!(!registry.is_running("wf_1"));
        assert!(!registry.request_cancel("wf_1"));

        let guard = registry.begin("wf_1");
        assert!(registry.is_running("wf_1"));
        assert!(!guard.is_cancelled());

        assert!(registry.request_cancel("wf_1"));
        assert!(guard.is_cancelled());

        drop(guard);
        assert!(!registry.is_running("wf_1"));
        assert!(!registry.request_cancel("wf_1"));
    }

    #[test]
    fn segundo_run_substitui_e_o_drop_do_primeiro_nao_apaga_o_segundo() {
        let registry = Arc::new(ActiveWorkflowRuns::new());
        let first = registry.begin("wf_1");
        let second = registry.begin("wf_1");

        assert!(registry.request_cancel("wf_1"));
        assert!(!first.is_cancelled(), "o cancelamento atinge o run atual");
        assert!(second.is_cancelled());

        drop(first);
        assert!(
            registry.is_running("wf_1"),
            "o fim do run antigo não remove o run atual"
        );
        drop(second);
        assert!(!registry.is_running("wf_1"));
    }
}
