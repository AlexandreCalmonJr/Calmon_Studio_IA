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

#[cfg(test)]
mod tests {
    use super::UpdateCheckResponse;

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
}
