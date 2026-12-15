//! Domínio `intelligence` (server/routes/intelligenceRouter.ts).
//!
//! **Nenhuma das três rotas foi migrada nesta fase.** Todas exigem sessão
//! (`requireAuth`; `productivity-roi` também `requireRole('admin')`) e leem
//! estado mutável do processo Node:
//!
//! - `GET /api/v1/intelligence/productivity-roi` → `serverState.tasksList` e
//!   `serverState.telemetryRecords`;
//! - `GET /api/v1/intelligence/tech-debt/:projectId` → `serverState.workspaceProjects`,
//!   `serverState.ideFiles` e arquivos do disco relativos a `process.cwd()`;
//! - `GET /api/v1/intelligence/executive-report` → os mesmos estados acima mais
//!   o papel da sessão (`admin` ou não) para a seção de ROI do Markdown.
//!
//! A validação de sessão ainda não tem mecanismo compartilhado entre Express e
//! Axum, e o proxy desta fase não repassa credenciais. Migrar essas rotas
//! exigiria transferir estado mutável do Node por header, o que duplicaria
//! regra de negócio e quebraria a regra de ouro (Node como único dono do
//! estado/SQLite até a Fase 5). Elas permanecem no Express e este módulo fixa a
//! fronteira: só registrar aqui quando houver contrato de auth e estado
//! equivalente.

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::{build_app, state::AppState};

    /// Rotas adiadas: o Axum deve continuar respondendo pelo fallback 404 até a
    /// migração ter auth/estado equivalentes. Se este teste quebrar, uma rota
    /// entrou no Axum sem contrato documentado.
    const DEFERRED_ROUTES: &[&str] = &[
        "/api/v1/intelligence/productivity-roi",
        "/api/v1/intelligence/tech-debt/projeto-contrato",
        "/api/v1/intelligence/executive-report",
    ];

    #[tokio::test]
    async fn dominio_intelligence_continua_adiado_no_axum() {
        for uri in DEFERRED_ROUTES {
            let response = build_app(AppState::new("4.2.1"))
                .oneshot(Request::builder().uri(*uri).body(Body::empty()).unwrap())
                .await
                .unwrap();

            assert_eq!(
                response.status(),
                StatusCode::NOT_FOUND,
                "{uri} não deveria estar exposta no Axum nesta fase"
            );
            assert_eq!(
                response
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .map(|value| value.to_str().unwrap()),
                Some("application/json"),
                "{uri}"
            );

            let body = response.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json["code"], "not_found", "{uri}");
            assert_eq!(json["detail"], json["error"], "{uri}");
        }
    }
}
