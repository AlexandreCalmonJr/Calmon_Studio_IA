//! DTOs compartilhados entre o Express (fonte de verdade atual) e o Axum.
//!
//! Cada tipo aqui espelha exatamente o JSON de uma rota `/api/v1/*`: os nomes
//! dos campos e a ordem de declaração preservam o contrato observável.

use serde::{Deserialize, Serialize};

/// Resposta de `GET /api/v1/system/update-check` (server/routes/systemRouter.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateCheckResponse {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub channel: String,
    pub status: String,
}

impl UpdateCheckResponse {
    /// Estado atual do contrato: sem consulta remota, canal estável e sempre `ok`.
    pub fn stable(version: impl Into<String>) -> Self {
        let version = version.into();
        Self {
            current_version: version.clone(),
            latest_version: version,
            update_available: false,
            channel: "stable".to_owned(),
            status: "ok".to_owned(),
        }
    }
}

/// Resposta de `GET /api/v1/system/health` (server/routes/systemRouter.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub components: HealthComponents,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HealthComponents {
    pub security_core: String,
    pub approval_engine: String,
    pub model_runtime: String,
    pub inference_queue: InferenceQueue,
    pub kill_switch: KillSwitch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InferenceQueue {
    pub active: u64,
    pub waiting: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KillSwitch {
    pub global_killed: bool,
}

impl HealthResponse {
    /// Espelha o handler Express: o kill-switch degrada o status e contém o security_core.
    pub fn from_kill_switch(global_killed: bool) -> Self {
        Self {
            status: if global_killed { "degraded" } else { "healthy" }.to_owned(),
            components: HealthComponents {
                security_core: if global_killed { "contained" } else { "active" }.to_owned(),
                approval_engine: "ready".to_owned(),
                model_runtime: "online".to_owned(),
                inference_queue: InferenceQueue {
                    active: 0,
                    waiting: 0,
                },
                kill_switch: KillSwitch { global_killed },
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{HealthResponse, UpdateCheckResponse};

    #[test]
    fn serializa_no_formato_do_express() {
        let json = serde_json::to_value(UpdateCheckResponse::stable("3.9.0")).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "current_version": "3.9.0",
                "latest_version": "3.9.0",
                "update_available": false,
                "channel": "stable",
                "status": "ok",
            })
        );
    }

    #[test]
    fn health_saudavel_serializa_como_o_express() {
        let json = serde_json::to_value(HealthResponse::from_kill_switch(false)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "status": "healthy",
                "components": {
                    "security_core": "active",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": false },
                },
            })
        );
    }

    #[test]
    fn health_com_kill_switch_serializa_degradado() {
        let json = serde_json::to_value(HealthResponse::from_kill_switch(true)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "status": "degraded",
                "components": {
                    "security_core": "contained",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": true },
                },
            })
        );
    }
}
