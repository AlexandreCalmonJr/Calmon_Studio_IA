// Domínio `integrations` (server/routes/integrationsRouter.ts) — Lote U.
// ## Enumeração das 18 rotas
// | # | Rota | Auth | Estado Node / SQLite / rede | Corpo/resposta | Situação |
// |---|---|---|---|---|---|
// | 1 | `GET /integrations` | sessão | `integrationConnectors`, `providerConnectivity`, `contextSets` | `{connectors,context_sets}` | **migrada** (estado via header) |
// | 2 | `PUT /integrations/:id` | sessão | muta conector + `integrationSecrets` (memória); grava `integration_connectors`+`context_sets` | conector; 404 | **migrada sob flag** |
// | 3 | `POST /integrations/github/inspect` | sessão | rede GitHub; muta conector; persiste | inspeção; 400 | adiada (rede + segredo em memória) |
// | 4 | `POST /integrations/github/import-skill` | sessão | rede GitHub; muta skills/contextSets; persiste | `{skill,context_set,inspection}`; 201/400 | adiada (rede + multi-namespace) |
// | 5 | `POST /integrations/figma/sync` | sessão | rede Figma + SSRF guard; muta conector/contextSets | `{pack,context_set,connector}`; 201/400 | adiada (rede externa) |
// | 6 | `POST /integrations/context-sets` | sessão | grava `context_sets` (+ conectores) | context set; 201/400 | **migrada sob flag** |
// | 7 | `PUT /integrations/context-sets/:id/agents` | sessão | muta context set; persiste | context set; 404 | **migrada sob flag** |
// | 8 | `DELETE /integrations/context-sets/:id` | sessão | remove context set; persiste | `{deleted:true}` | **migrada sob flag** |
// | 9 | `GET /github/history` | sessão | `githubInspectionStore` (Map em memória) + constante | `{examples,items}` | **migrada** (estado via header) |
// | 10 | `POST /github/inspect` | sessão | rede GitHub (+ IA opcional); muta o Map | inspeção; 400 | adiada (rede/IA) |
// | 11 | `POST /github/incorporate` | sessão | muta agents/skills/knowledge e persiste 4 namespaces | `{mode,inspection,created,message}`; 201/400/404 | adiada (memória do Node + multi-namespace) |
// | 12 | `GET /integrations/oauth/:provider/status` | sessão | `oauthClientCredentials` (Map em memória) + env | status; 404 | adiada (estado em memória) |
// | 13 | `POST /integrations/oauth/:provider/credentials` | sessão | grava `oauthClientCredentials` (memória) | status; 400/404 | adiada (estado em memória) |
// | 14 | `DELETE /integrations/oauth/:provider/credentials` | sessão | apaga `oauthClientCredentials` (memória) | status; 404 | adiada (estado em memória) |
// | 15 | `GET /integrations/oauth/github/start` | sessão | `oauthStates` em memória + redirect externo | 302; 501 | adiada (OAuth) |
// | 16 | `GET /integrations/oauth/github/callback` | pública (state) | troca code por token na rede; grava conector | redirect; 400/500/501 | adiada (OAuth/rede) |
// | 17 | `GET /integrations/oauth/google/start` | sessão | `oauthStates` em memória + redirect externo | 302; 501 | adiada (OAuth) |
// | 18 | `GET /integrations/oauth/google/callback` | pública (state) | troca code por token na rede; grava conector | redirect; 400/500/501 | adiada (OAuth/rede) |
// ## Fronteira declarada
// As 12 adiadas exigem algo que o Axum não possui hoje:
// - **rede externa**: 3, 4, 5, 10 (GitHub/Figma) e 16, 18 (troca do code
//   OAuth por token no GitHub/Google);
// - **IA opcional**: 10 (`inspectGitHubRepoDetailed`);
// - **segredos/mapas em memória do Express sem equivalente**: `integrationSecrets`
//   (3, 4, 5), `githubInspectionStore` (10, 11), `oauthClientCredentials`
//   (12-18) e `oauthStates` (15-18);
// - **mutações multi-namespace de outros domínios**: 4 (`skills_list`,
//   `context_sets` e snapshot do workspace), 11 (`skills_list`,
//   `knowledge_docs`, espelhos `agents`/`skills`/`knowledge`/`workflows` e
//   `agent_versions`) e 16/18 (conector + segredo em memória).
// Além disso, o proxy do Express (`server.ts`) só encaminha ao Axum as 6 rotas
// já migradas: nenhuma adiada recebe os headers de estado e, no modo frontdoor
// (Axum na frente), um 503 de POST não tem fallback. Migrá-las sem essa ligação
// as deixaria inalcançáveis ou quebradas. Elas seguem no Express.
// ## Leitura
// O Node é a fonte da verdade desta fase: o proxy injeta o estado em headers
// internos e o Axum só o serializa de volta na ordem do Express. Header
// ausente → **503**; inválido/acima do teto → **400**; acima do teto o proxy
// OMITE o header (nunca trunca) e o Express atende.
// ## Escrita
// Só com `CALMON_RUST_WRITES` contendo `integrations`: lease → epoch →
// conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag
// as rotas de escrita não existem aqui e o Express atende como hoje. O
// `integrationSecrets` (token puro) é memória do Express: o proxy espelha o
// token recebido depois de um 2xx, porque o Axum nunca grava o segredo.
use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{IntegrationsError, IntegrationsRepository};
use serde_json::{json, Map, Value};
use std::cmp::Ordering;
// Lista de conectores serializada pelo proxy (JSON em ASCII).
const INTEGRATION_CONNECTORS_HEADER: &str = "x-calmon-integration-connectors";
// `providerConnectivity.huggingface_connected` (`0|1`), mesma semântica do
// header usado pelo domínio models.
const HF_CONNECTED_HEADER: &str = "x-calmon-hf-connected";
// `serverState.contextSets` serializado pelo proxy.
const CONTEXT_SETS_HEADER: &str = "x-calmon-context-sets";
// `Array.from(serverState.githubInspectionStore.values())` do proxy.
const GITHUB_INSPECTIONS_HEADER: &str = "x-calmon-github-inspections";
// Teto da lista de conectores (5 registros pequenos).
pub const MAX_INTEGRATION_CONNECTORS_HEADER_BYTES: usize = 8_192;
// Teto dos context sets (conteúdo de até 2.400 unidades por item).
pub const MAX_CONTEXT_SETS_HEADER_BYTES: usize = 12_288;
// Teto do histórico de inspeções em memória.
pub const MAX_GITHUB_INSPECTIONS_HEADER_BYTES: usize = 12_288;
// `CURATED_GITHUB_EXAMPLES` de `src/services/studios/githubImporterEngine.ts`
// (constante exportada; o contrato compara Express × Axum byte a byte).
const CURATED_GITHUB_EXAMPLES: [(&str, &str, &str); 4] = [
    (
        "n8n-io/n8n",
        "https://github.com/n8n-io/n8n",
        "Automação de fluxos e integrações",
    ),
    (
        "tiangolo/fastapi",
        "https://github.com/tiangolo/fastapi",
        "Framework Python moderno para APIs",
    ),
    (
        "shadcn-ui/ui",
        "https://github.com/shadcn-ui/ui",
        "Componentes acessíveis de interface",
    ),
    (
        "vercel/ai",
        "https://github.com/vercel/ai",
        "SDK de aplicações e agentes de IA",
    ),
];
fn curated_github_examples() -> Value {
    Value::Array(
        CURATED_GITHUB_EXAMPLES
            .iter()
            .map(|(label, url, hint)| json!({ "label": label, "url": url, "hint": hint }))
            .collect(),
    )
}
pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.integrations_writer.is_some();
    let mut session_routes = Router::new()
        .route("/api/v1/integrations", get(list_integrations))
        .route("/api/v1/github/history", get(github_history));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/integrations/{id}", put(update_connector))
            .route(
                "/api/v1/integrations/context-sets",
                post(create_context_set),
            )
            .route(
                "/api/v1/integrations/context-sets/{id}/agents",
                put(update_context_set_agents),
            )
            .route(
                "/api/v1/integrations/context-sets/{id}",
                axum::routing::delete(delete_context_set),
            );
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}
// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
fn state_header<'a>(
    headers: &'a HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<&'a str, ApiError> {
    let value = headers.get(name).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {name} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(invalid_code, format!("Header {name} inválido (não ASCII)."))
    })?;
    if raw.len() > max_bytes {
        return Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} excede {max_bytes} bytes."),
        ));
    }
    Ok(raw)
}
fn array_header(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<Vec<Value>, ApiError> {
    let raw = state_header(headers, name, max_bytes, invalid_code)?;
    serde_json::from_str::<Vec<Value>>(raw).map_err(|_| {
        ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser o JSON de uma lista."),
        )
    })
}
fn set_field(record: &mut Value, key: &str, value: Value) {
    if let Value::Object(map) = record {
        map.insert(key.to_owned(), value);
        return;
    }
    let mut map = Map::new();
    map.insert(key.to_owned(), value);
    *record = Value::Object(map);
}
// 1. `GET /integrations`: espelha o map do Express, sincronizando o
// `connected` do Hugging Face com `providerConnectivity`.
async fn list_integrations(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let has_legacy_projection = headers.contains_key(INTEGRATION_CONNECTORS_HEADER)
        || headers.contains_key(HF_CONNECTED_HEADER)
        || headers.contains_key(CONTEXT_SETS_HEADER);

    let (mut connectors, context_sets, hf_connected) = if has_legacy_projection {
        // Durante o proxy, os três valores precisam chegar juntos. Um header
        // parcial não deve misturar snapshots de épocas diferentes.
        let connectors = array_header(
            &headers,
            INTEGRATION_CONNECTORS_HEADER,
            MAX_INTEGRATION_CONNECTORS_HEADER_BYTES,
            "invalid_integration_connectors_header",
        )?;
        let hf_raw = headers.get(HF_CONNECTED_HEADER).ok_or_else(|| {
            ApiError::service_unavailable(
                "Estado indisponível: header interno x-calmon-hf-connected ausente.",
            )
        })?;
        let hf_connected = match hf_raw.to_str().ok() {
            Some("1") => true,
            Some("0") => false,
            _ => {
                return Err(ApiError::bad_request(
                    "invalid_hf_connected_header",
                    "Header x-calmon-hf-connected deve ser 0 ou 1.",
                ))
            }
        };
        let context_sets = array_header(
            &headers,
            CONTEXT_SETS_HEADER,
            MAX_CONTEXT_SETS_HEADER_BYTES,
            "invalid_context_sets_header",
        )?;
        (connectors, context_sets, Some(hf_connected))
    } else {
        let path = state
            .storage
            .as_deref()
            .map(|storage| storage.path().to_path_buf())
            .ok_or_else(|| {
                ApiError::service_unavailable("Storage SQLite não configurado para integrações.")
            })?;
        let loaded = tokio::task::spawn_blocking(move || {
            let repo =
                IntegrationsRepository::read_only(path).map_err(|error| error.to_string())?;
            let connectors = repo
                .load_connectors()
                .map_err(|error| error.to_string())?
                .unwrap_or_else(IntegrationsRepository::default_connectors);
            let context_sets = repo
                .load_context_sets()
                .map_err(|error| error.to_string())?
                .unwrap_or_default();
            let hf_connected = connectors
                .iter()
                .find(|connector| {
                    connector.get("id").and_then(Value::as_str) == Some("huggingface")
                })
                .and_then(|connector| connector.get("connected"))
                .and_then(Value::as_bool);
            Ok::<_, String>((connectors, context_sets, hf_connected))
        })
        .await
        .map_err(|error| {
            ApiError::internal(format!("Leitura de integrações foi interrompida: {error}"))
        })?
        .map_err(|error| {
            ApiError::service_unavailable(format!(
                "Snapshots de integrações indisponíveis: {error}"
            ))
        })?;
        loaded
    };

    if let Some(hf_connected) = hf_connected {
        for connector in &mut connectors {
            if connector.get("id").and_then(Value::as_str) == Some("huggingface") {
                set_field(connector, "connected", Value::Bool(hf_connected));
            }
        }
    }
    let mut out = Map::new();
    out.insert("connectors".to_owned(), Value::Array(connectors));
    out.insert("context_sets".to_owned(), Value::Array(context_sets));
    Ok(Json(Value::Object(out)))
}
// 9. `GET /github/history`: o Map do Node chega como lista e é ordenado com o
// mesmo comparador do Express (`a.inspectedAt < b.inspectedAt ? 1 : -1`).
async fn github_history(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let mut items = array_header(
        &headers,
        GITHUB_INSPECTIONS_HEADER,
        MAX_GITHUB_INSPECTIONS_HEADER_BYTES,
        "invalid_github_inspections_header",
    )?;
    items.sort_by(|left, right| {
        let left = left
            .get("inspectedAt")
            .and_then(Value::as_str)
            .unwrap_or("");
        let right = right
            .get("inspectedAt")
            .and_then(Value::as_str)
            .unwrap_or("");
        // O comparador do Express nunca devolve 0; a ordenação estável mantém
        // a ordem de inserção para chaves iguais nos dois lados.
        if left < right {
            Ordering::Greater
        } else {
            Ordering::Less
        }
    });
    let mut out = Map::new();
    out.insert("examples".to_owned(), curated_github_examples());
    out.insert("items".to_owned(), Value::Array(items));
    Ok(Json(Value::Object(out)))
}
// --------------------------------------------------------------- escrita
// Erro local: 400/404 de handler saem `{detail, code}` (o wrapper do Express
// acrescenta o code); [`ApiError`] fica para 401/403/503/500.
enum IntegrationsRouteError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}
impl IntegrationsRouteError {
    fn detail(status: StatusCode, detail: impl Into<String>) -> Self {
        Self::Detail {
            status,
            detail: detail.into(),
            code: if status == StatusCode::NOT_FOUND {
                "not_found"
            } else {
                "api_error"
            },
        }
    }
}
impl From<ApiError> for IntegrationsRouteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl From<IntegrationsError> for IntegrationsRouteError {
    fn from(value: IntegrationsError) -> Self {
        match value {
            IntegrationsError::Validation(message) => {
                Self::detail(StatusCode::BAD_REQUEST, message)
            }
            IntegrationsError::StateMissing(namespace) => Self::Api(ApiError::service_unavailable(
                format!("Estado do domínio integrations ausente no snapshot: {namespace}."),
            )),
            IntegrationsError::Storage(err) => Self::Api(ApiError::internal(format!(
                "Falha ao escrever no domínio integrations: {err}"
            ))),
        }
    }
}
impl axum::response::IntoResponse for IntegrationsRouteError {
    fn into_response(self) -> axum::response::Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail {
                status,
                detail,
                code,
            } => (
                status,
                Json(DetailCodeError {
                    detail,
                    code: code.to_owned(),
                }),
            )
                .into_response(),
        }
    }
}
// Executa uma operação de escrita sob lease (`spawn_blocking`: rusqlite é
// síncrono e a espera pelo lease não pode bloquear o runtime).
async fn run_integrations_write<T, F>(state: &AppState, op: F) -> Result<T, IntegrationsRouteError>
where
    T: Send + 'static,
    F: FnOnce(&IntegrationsRepository) -> Result<T, IntegrationsError> + Send + 'static,
{
    let writer = state.integrations_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de integrations não configurado (CALMON_RUST_WRITES=integrations).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = IntegrationsRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de integrations falhou: {err}")))?
    .map_err(|err| match err {
        crate::writer::DomainWriteError::Write(write) => {
            IntegrationsRouteError::Api(write.into_api_error(domain))
        }
        crate::writer::DomainWriteError::Domain(domain_err) => domain_err.into(),
    })
}
fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}
// 2. `PUT /integrations/:id` (200/404).
async fn update_connector(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, IntegrationsRouteError> {
    let body = body_value(body);
    let updated = run_integrations_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.ensure_default_state(&now)?;
        repo.update_connector(&id, &body, &now)
    })
    .await?;
    match updated {
        Some(connector) => Ok(Json(connector)),
        None => Err(IntegrationsRouteError::detail(
            StatusCode::NOT_FOUND,
            "Integração não encontrada.",
        )),
    }
}
// 6. `POST /integrations/context-sets` (201/400).
async fn create_context_set(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), IntegrationsRouteError> {
    let body = body_value(body);
    let created = run_integrations_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.ensure_default_state(&now)?;
        repo.create_context_set(&body, &now, None)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}
// 7. `PUT /integrations/context-sets/:id/agents` (200/404).
async fn update_context_set_agents(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, IntegrationsRouteError> {
    let body = body_value(body);
    let updated = run_integrations_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.ensure_default_state(&now)?;
        repo.update_context_set_agents(&id, &body, &now)
    })
    .await?;
    match updated {
        Some(context) => Ok(Json(context)),
        None => Err(IntegrationsRouteError::detail(
            StatusCode::NOT_FOUND,
            "Context Set não encontrado.",
        )),
    }
}
// 8. `DELETE /integrations/context-sets/:id` (200 sempre).
async fn delete_context_set(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, IntegrationsRouteError> {
    run_integrations_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.ensure_default_state(&now)?;
        repo.delete_context_set(&id, &now)
    })
    .await?;
    Ok(Json(json!({ "deleted": true })))
}
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    const BASE_DDL: &[&str] = &["CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )"];
    const CONNECTORS: &str = r#"[
        {"id":"github","name":"GitHub","connected":false,"masked_token":"","target_ref":"","allowed_agents":[]},
        {"id":"huggingface","name":"Hugging Face","connected":false,"masked_token":"","target_ref":"","allowed_agents":[]}
    ]"#;
    const CONTEXT_SETS: &str = r#"[
        {"id":"ctx_1","name":"Contexto 1","description":"d","source_type":"markdown","source_ref":"manual.md","content":"c","token_estimate":40,"allowed_agents":["calmon_master"],"tags":["contexto"],"created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z"}
    ]"#;
    /// Header HTTP não aceita quebras de linha: o proxy envia o JSON compacto.
    fn compact(raw: &str) -> String {
        serde_json::to_string(&serde_json::from_str::<Value>(raw).unwrap()).unwrap()
    }
    struct Response {
        status: StatusCode,
        json: Value,
    }
    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = match body {
            Some(raw) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(raw.to_owned()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response { status, json }
    }
    async fn integrations_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        sqlx::query(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
             VALUES ('integration_connectors', ?1, '2026-01-01'),
                    ('context_sets', ?2, '2026-01-01')",
        )
        .bind(CONNECTORS)
        .bind(CONTEXT_SETS)
        .execute(builder.pool())
        .await
        .unwrap();
        let fixture = builder.finish().await;
        (
            AppState::new("4.3.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }
    fn integrations_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "integrations",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }
    fn read_headers(connectors: &str, hf: &str, context_sets: &str) -> Vec<(String, String)> {
        vec![
            ("x-calmon-session".to_owned(), SESSION.to_owned()),
            (
                "x-calmon-integration-connectors".to_owned(),
                compact(connectors),
            ),
            ("x-calmon-hf-connected".to_owned(), hf.to_owned()),
            ("x-calmon-context-sets".to_owned(), compact(context_sets)),
        ]
    }
    #[tokio::test]
    async fn leitura_sem_sessao_responde_401() {
        let (state, _fixture) = integrations_app().await;
        let response = send(state, Method::GET, "/api/v1/integrations", &[], None).await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn integracoes_exige_headers_de_estado() {
        let (state, _fixture) = integrations_app().await;
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/integrations",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        // Sem os headers do proxy, a leitura usa o snapshot SQLite semeado.
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json["connectors"][0]["id"], "github");
        assert_eq!(missing.json["context_sets"][0]["id"], "ctx_1");
        let invalid = send(
            state,
            Method::GET,
            "/api/v1/integrations",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-integration-connectors", "nao-json"),
                ("x-calmon-hf-connected", "0"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json["code"],
            "invalid_integration_connectors_header"
        );
    }
    #[tokio::test]
    async fn lista_integracoes_sincroniza_huggingface() {
        let (state, _fixture) = integrations_app().await;
        let headers = read_headers(CONNECTORS, "1", CONTEXT_SETS);
        let refs: Vec<(&str, &str)> = headers
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect();
        let response = send(state, Method::GET, "/api/v1/integrations", &refs, None).await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        assert_eq!(response.json["connectors"][0]["id"], "github");
        assert_eq!(response.json["connectors"][0]["connected"], false);
        assert_eq!(response.json["connectors"][1]["id"], "huggingface");
        assert_eq!(response.json["connectors"][1]["connected"], true);
        assert_eq!(response.json["context_sets"][0]["id"], "ctx_1");
    }
    #[tokio::test]
    async fn historico_github_ordena_por_inspected_at_desc() {
        let (state, _fixture) = integrations_app().await;
        let inspections = r#"[
            {"id":"a","inspectedAt":"2026-01-01T00:00:00.000Z"},
            {"id":"c","inspectedAt":"2026-01-03T00:00:00.000Z"},
            {"id":"b","inspectedAt":"2026-01-02T00:00:00.000Z"}
        ]"#;
        let compact_inspections = compact(inspections);
        let response = send(
            state,
            Method::GET,
            "/api/v1/github/history",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-github-inspections", compact_inspections.as_str()),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        assert_eq!(response.json["examples"].as_array().unwrap().len(), 4);
        assert_eq!(response.json["examples"][0]["label"], "n8n-io/n8n");
        let ids: Vec<&str> = response.json["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["c", "b", "a"]);
    }
    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = integrations_app().await;
        let session = [("x-calmon-session", SESSION)];
        let create = send(
            state.clone(),
            Method::POST,
            "/api/v1/integrations/context-sets",
            &session,
            Some(r#"{"name":"n","content":"c"}"#),
        )
        .await;
        assert_eq!(
            create.status,
            StatusCode::NOT_FOUND,
            "veio {:?} {:?}",
            create.status,
            create.json
        );
        let update = send(
            state.clone(),
            Method::PUT,
            "/api/v1/integrations/github",
            &session,
            Some("{}"),
        )
        .await;
        assert_eq!(update.status, StatusCode::NOT_FOUND);
        let delete = send(
            state,
            Method::DELETE,
            "/api/v1/integrations/context-sets/ctx_1",
            &session,
            None,
        )
        .await;
        assert_eq!(delete.status, StatusCode::NOT_FOUND);
    }
    #[tokio::test]
    async fn escritas_sob_lease_quando_o_escritor_existe() {
        let (state, fixture) = integrations_app().await;
        let (writer, _lease_dir) = integrations_writer(fixture.db.path(), 500);
        let state = state.with_integrations_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let updated = send(
            state.clone(),
            Method::PUT,
            "/api/v1/integrations/github",
            &auth,
            Some(r#"{"connected":true,"token":"ghp_abcdefghijkl","target_ref":" acme/repo ","allowed_agents":["dev",2]}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["connected"], true);
        assert_eq!(updated.json["masked_token"], "ghp_••••••ijkl");
        assert_eq!(updated.json["target_ref"], "acme/repo");
        assert_eq!(updated.json["allowed_agents"], json!(["dev", "2"]));
        let missing = send(
            state.clone(),
            Method::PUT,
            "/api/v1/integrations/nao_existe",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["detail"], "Integração não encontrada.");
        assert_eq!(missing.json["code"], "not_found");
        assert!(missing.json.get("error").is_none());
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/integrations/context-sets",
            &auth,
            Some(r#"{"name":"  Novo  ","content":"  conteúdo  "}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["name"], "Novo");
        assert_eq!(created.json["content"], "conteúdo");
        assert_eq!(created.json["token_estimate"], 40);
        assert_eq!(created.json["allowed_agents"], json!(["calmon_master"]));
        let created_id = created.json["id"].as_str().unwrap().to_owned();
        assert!(created_id.starts_with("ctx_"));
        assert_eq!(created_id.len(), 14);
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/integrations/context-sets",
            &auth,
            Some(r#"{"name":"só nome"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json["detail"],
            "Nome e conteúdo são obrigatórios para o Context Set."
        );
        assert_eq!(invalid.json["code"], "api_error");
        let assigned = send(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/integrations/context-sets/{created_id}/agents"),
            &auth,
            Some(r#"{"allowed_agents":["a","b"]}"#),
        )
        .await;
        assert_eq!(assigned.status, StatusCode::OK);
        assert_eq!(assigned.json["allowed_agents"], json!(["a", "b"]));
        let missing_ctx = send(
            state.clone(),
            Method::PUT,
            "/api/v1/integrations/context-sets/ctx_outro/agents",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing_ctx.status, StatusCode::NOT_FOUND);
        assert_eq!(missing_ctx.json["detail"], "Context Set não encontrado.");
        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/integrations/context-sets/{created_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, json!({ "deleted": true }));
    }
    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = integrations_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "integrations",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_integrations_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::PUT,
            "/api/v1/integrations/github",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
    /// As 12 rotas adiadas não existem no Axum (404 do envelope); o proxy do
    /// Express continua atendendo cada uma. Inclui as 3 de credenciais OAuth e
    /// os 2 callbacks públicos.
    #[tokio::test]
    async fn dominio_integrations_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = integrations_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let deferred = [
            (Method::POST, "/api/v1/integrations/github/inspect"),
            (Method::POST, "/api/v1/integrations/github/import-skill"),
            (Method::POST, "/api/v1/integrations/figma/sync"),
            (Method::POST, "/api/v1/github/inspect"),
            (Method::POST, "/api/v1/github/incorporate"),
            (Method::GET, "/api/v1/integrations/oauth/github/status"),
            (
                Method::POST,
                "/api/v1/integrations/oauth/github/credentials",
            ),
            (
                Method::DELETE,
                "/api/v1/integrations/oauth/github/credentials",
            ),
            (Method::GET, "/api/v1/integrations/oauth/github/start"),
            (
                Method::GET,
                "/api/v1/integrations/oauth/github/callback?code=c&state=s",
            ),
            (Method::GET, "/api/v1/integrations/oauth/google/start"),
            (
                Method::GET,
                "/api/v1/integrations/oauth/google/callback?code=c&state=s",
            ),
        ];
        for (method, uri) in deferred {
            let label = format!("{method} {uri}");
            let response = send(state.clone(), method, uri, &auth, Some("{}")).await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{label}");
            assert_eq!(response.json["code"], "not_found", "{label}");
        }
    }
}
