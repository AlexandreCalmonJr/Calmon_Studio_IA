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

/// Resposta de `GET /api/v1/system/sidecar` (server/routes/systemRouter.ts).
///
/// O Axum não fala com o supervisor Python nesta fase: o proxy do Express
/// injeta o estado atual no header interno `X-Calmon-Sidecar-Status` e o Node
/// continua sendo a fonte da verdade.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SidecarStatusResponse {
    pub state: String,
    pub url: String,
    pub pid: Option<i64>,
    pub restarts: u64,
    #[serde(rename = "lastError")]
    pub last_error: Option<String>,
}

/// Resposta de `GET /api/v1/system/onboarding`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OnboardingResponse {
    pub completed: bool,
}

/// Item da resposta de `GET /api/v1/skills` (server/routes/skillsRouter.ts).
///
/// A ordem dos campos espelha a construção do objeto no Express (seed, create,
/// import-ecc e packs usam a mesma ordem), o que mantém o JSON serializado
/// idêntico byte a byte. `extra` preserva chaves adicionais que o Node venha a
/// incluir (a lista é `Array<any>` no Express) sem descartar dados no caminho
/// Node → header → Axum.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkillRecord {
    pub id: String,
    pub name: String,
    pub version: String,
    pub origin: String,
    pub license: String,
    pub description: String,
    pub domain: String,
    pub allowed_tools: Vec<String>,
    pub required_permissions: Vec<String>,
    pub assigned_agents: Vec<String>,
    pub content_hash: String,
    pub is_approved: bool,
    pub is_revoked: bool,
    pub instructions: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

/// Resposta de `GET /api/v1/skills/ponytail` (server/routes/skillsRouter.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PonytailState {
    pub level: String,
    pub active: bool,
    pub description: String,
}

#[cfg(test)]
mod tests {
    use super::{
        HealthResponse, OnboardingResponse, PonytailState, SidecarStatusResponse, SkillRecord,
        UpdateCheckResponse,
    };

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
    fn sidecar_serializa_na_mesma_ordem_do_express() {
        let status = SidecarStatusResponse {
            state: "unavailable".to_owned(),
            url: "http://127.0.0.1:8001".to_owned(),
            pid: None,
            restarts: 0,
            last_error: Some("supervisor não iniciado".to_owned()),
        };

        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            r#"{"state":"unavailable","url":"http://127.0.0.1:8001","pid":null,"restarts":0,"lastError":"supervisor não iniciado"}"#
        );
    }

    #[test]
    fn sidecar_serializa_supervisor_ativo() {
        let status: SidecarStatusResponse = serde_json::from_str(
            r#"{"state":"running","url":"http://127.0.0.1:8001","pid":4321,"restarts":2,"lastError":null}"#,
        )
        .unwrap();

        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            r#"{"state":"running","url":"http://127.0.0.1:8001","pid":4321,"restarts":2,"lastError":null}"#
        );
    }

    #[test]
    fn onboarding_serializa_como_o_express() {
        assert_eq!(
            serde_json::to_string(&OnboardingResponse { completed: true }).unwrap(),
            r#"{"completed":true}"#
        );
        assert_eq!(
            serde_json::to_string(&OnboardingResponse { completed: false }).unwrap(),
            r#"{"completed":false}"#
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

    const SKILL_RAW: &str = r#"{"id":"skill_antiphishing","name":"Detector de Links & Golpes","version":"1.3.0","origin":"builtin","license":"MIT","description":"Analisa links suspeitos.","domain":"security","allowed_tools":["threat_scanner","pdf_inspector"],"required_permissions":["security:read"],"assigned_agents":["sentinel_security"],"content_hash":"sha256:7d31a0c9f1","is_approved":true,"is_revoked":false,"instructions":"Classifique links.","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z"}"#;

    #[test]
    fn skill_record_serializa_byte_a_byte_como_o_express() {
        let record: SkillRecord = serde_json::from_str(SKILL_RAW).unwrap();
        assert_eq!(serde_json::to_string(&record).unwrap(), SKILL_RAW);
    }

    #[test]
    fn skill_record_preserva_campos_extras_no_fim() {
        let raw = SKILL_RAW.replace(
            r#""updated_at":"2026-01-01T00:00:00.000Z""#,
            r#""updated_at":"2026-01-01T00:00:00.000Z","future_field":42"#,
        );
        let record: SkillRecord = serde_json::from_str(&raw).unwrap();
        assert_eq!(record.extra.get("future_field"), Some(&serde_json::json!(42)));
        assert_eq!(serde_json::to_string(&record).unwrap(), raw);
    }

    #[test]
    fn ponytail_state_serializa_byte_a_byte_como_o_express() {
        let raw = r#"{"level":"senior","active":true,"description":"Validação de contexto, integridade de patch e revisão de segurança antes de alterações críticas."}"#;
        let state: PonytailState = serde_json::from_str(raw).unwrap();
        assert_eq!(serde_json::to_string(&state).unwrap(), raw);
    }
}
