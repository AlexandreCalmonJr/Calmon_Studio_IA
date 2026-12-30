//! Estado compartilhado do backend local (endpoint, status e processo gerenciado).

use std::sync::{Mutex, MutexGuard};

use serde::Serialize;

use crate::runtime::sidecar::{SHUTDOWN_GRACE, SidecarRuntime};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BackendStatus {
    #[default]
    Starting,
    Ready,
    Failed,
    Stopped,
}

#[derive(Default)]
struct BackendRuntimeState {
    endpoint: Option<String>,
    status: BackendStatus,
    child: Option<SidecarRuntime>,
}

/// Snapshot devolvido ao frontend pelo comando `get_backend_endpoint`.
#[derive(Debug, Clone, Serialize)]
pub struct BackendSnapshot {
    pub url: Option<String>,
    pub status: BackendStatus,
}

/// Mutex com endpoint, status e handle do processo backend gerenciado.
#[derive(Default)]
pub struct AppState {
    backend: Mutex<BackendRuntimeState>,
}

impl AppState {
    fn lock(&self) -> MutexGuard<'_, BackendRuntimeState> {
        self.backend
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn snapshot(&self) -> BackendSnapshot {
        let guard = self.lock();
        BackendSnapshot {
            url: guard.endpoint.clone(),
            status: guard.status,
        }
    }

    pub fn set_starting(&self, endpoint: &str) {
        let mut guard = self.lock();
        guard.endpoint = Some(endpoint.to_string());
        guard.status = BackendStatus::Starting;
    }

    pub fn set_ready(&self, endpoint: &str) {
        let mut guard = self.lock();
        guard.endpoint = Some(endpoint.to_string());
        guard.status = BackendStatus::Ready;
    }

    pub fn set_failed(&self, endpoint: Option<&str>) {
        let mut guard = self.lock();
        if let Some(endpoint) = endpoint {
            guard.endpoint = Some(endpoint.to_string());
        }
        guard.status = BackendStatus::Failed;
    }

    pub fn attach_child(&self, child: SidecarRuntime) {
        self.lock().child = Some(child);
    }

    fn take_child(&self) -> Option<SidecarRuntime> {
        self.lock().child.take()
    }

    /// Encerra o sidecar (se houver) e marca o backend como parado.
    /// Idempotente: pode ser chamado em `ExitRequested` e em `Exit`.
    pub fn shutdown(&self) {
        if let Some(mut child) = self.take_child() {
            child.shutdown_blocking(SHUTDOWN_GRACE);
        }
        self.lock().status = BackendStatus::Stopped;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_endpoint_and_status() {
        let state = AppState::default();
        assert_eq!(state.snapshot().status, BackendStatus::Starting);
        assert_eq!(state.snapshot().url, None);

        state.set_starting("http://127.0.0.1:3001");
        let snapshot = state.snapshot();
        assert_eq!(snapshot.status, BackendStatus::Starting);
        assert_eq!(snapshot.url.as_deref(), Some("http://127.0.0.1:3001"));

        state.set_ready("http://127.0.0.1:3001");
        assert_eq!(state.snapshot().status, BackendStatus::Ready);

        state.set_failed(Some("http://127.0.0.1:3001"));
        assert_eq!(state.snapshot().status, BackendStatus::Failed);

        state.shutdown();
        assert_eq!(state.snapshot().status, BackendStatus::Stopped);
    }
}
