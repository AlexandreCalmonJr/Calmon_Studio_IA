//! Domínio `maestro` (server/routes/maestroRouter.ts) — Lote I da Fase 4.
//!
//! ## Enumeração das 11 rotas
//!
//! | # | Rota | Auth | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /maestro/playbooks` | `requireAuth` | constante estática `ENRICHED_AGENT_PLAYBOOKS` | **migrada** |
//! | 2 | `POST /maestro/route` | `requireAuth` | motor de roteamento do Maestro + cache semântica (grava) + conectores externos | adiada (IA do Maestro + cache de escrita) |
//! | 3 | `POST /maestro/excel-dashboard` | `requireAuth` | função pura `buildExcelGenUiDashboard` | **migrada** |
//! | 4 | `POST /offline-brain/cache` | `requireAuth` | grava `offline_semantic_cache` | **migrada sob flag** |
//! | 5 | `POST /offline-brain/query` | `requireAuth` | lê `offline_semantic_cache` | **migrada** |
//! | 6 | `GET /offline-brain/queue` | `requireAuth` | lê `offline_sync_queue` | **migrada** |
//! | 7 | `POST /offline-brain/queue` | `requireAuth` | grava `offline_sync_queue` | **migrada sob flag** |
//! | 8 | `POST /offline-brain/sync` | `requireAuth` | atualiza `offline_sync_queue` | **migrada sob flag** |
//! | 9 | `GET /domains/economy/selic` | `requireAuth` | rede externa (BCB SGS) | adiada (estado insubstituível do Node: conectores externos) |
//! | 10 | `GET /domains/science/search` | `requireAuth` | rede externa (OpenAlex) | adiada (idem) |
//! | 11 | `GET /domains/health/product/:barcode` | `requireAuth` | rede externa (Open Food Facts) | adiada (idem) |
//!
//! ## Fronteira
//!
//! As rotas 9–11 são integrações do Maestro com serviços externos (BCB,
//! OpenAlex, Open Food Facts): o valor e a disponibilidade vêm da rede, fora
//! do processo, e o Node já é dono dos conectores (`domainConnectors.ts`)
//! usados também pela rota 2. A rota 2 combina o motor de roteamento do
//! Maestro (IA de orquestração) com escrita na cache semântica e com esses
//! conectores; portá-la exigiria duplicar a regra do motor antes de ele ter
//! dono em Rust. As 4 restantes ficam em Express até esses contratos.
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `maestro`: lease → epoch → conexão
//! gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as
//! rotas 4/7/8 não existem aqui e o Express atende como hoje.

use axum::extract::State;
use axum::http::StatusCode;
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use calmon_storage::{
    build_excel_gen_ui_dashboard, js_string, js_truthy, maestro_playbooks, MaestroRepository,
    StorageError,
};
use serde_json::{Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

/// Limiar padrão de `querySemanticCache`.
const SEMANTIC_CACHE_THRESHOLD: f64 = 0.42;
/// Defaults de `listPendingSync(userId)`.
const QUEUE_LIMIT: i64 = 100;
const QUEUE_OFFSET: i64 = 0;

pub fn router(state: AppState) -> Router<AppState> {
    // As 3 rotas de escrita só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `maestro`).
    let writes_enabled = state.maestro_writer.is_some();
    let mut session_routes = Router::new()
        .route("/api/v1/maestro/playbooks", get(playbooks))
        .route("/api/v1/maestro/excel-dashboard", post(excel_dashboard))
        .route("/api/v1/offline-brain/query", post(query_cache))
        .route("/api/v1/offline-brain/queue", get(list_queue));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/offline-brain/cache", post(store_cache))
            .route("/api/v1/offline-brain/queue", post(enqueue_action))
            .route("/api/v1/offline-brain/sync", post(sync_queue));
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

/// Erro local: o 400 de `POST /offline-brain/cache` do Express responde só
/// `{detail}` (sem `code`); [`ApiError`] cobre 401/403/503/500.
enum MaestroError {
    Api(ApiError),
    Detail { status: StatusCode, detail: String },
}

impl From<ApiError> for MaestroError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for MaestroError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail { status, detail } => {
                (status, Json(serde_json::json!({ "detail": detail }))).into_response()
            }
        }
    }
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, MaestroError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para maestro.").into()
        })
}

fn storage_error(err: StorageError) -> MaestroError {
    tracing::warn!(error = %err, "falha ao consultar maestro no SQLite");
    ApiError::internal("Falha ao consultar os dados do Maestro.").into()
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

/// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, MaestroError>
where
    T: Send + 'static,
    F: FnOnce(&MaestroRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = MaestroRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura do maestro falhou: {err}")))?
    .map_err(storage_error)
}

/// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono e a
/// espera pelo lease não pode bloquear o runtime).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, MaestroError>
where
    T: Send + 'static,
    F: FnOnce(&MaestroRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.maestro_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de maestro não configurado (CALMON_RUST_WRITES=maestro).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = MaestroRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita do maestro falhou: {err}")))?
    .map_err(|err| MaestroError::Api(err.into_api_error(domain)))
}

// ------------------------------------------------------------------ leituras

/// 1. `GET /maestro/playbooks` (constante estática, sem banco).
async fn playbooks() -> Json<Value> {
    let mut out = Map::new();
    out.insert("playbooks".to_owned(), maestro_playbooks());
    Json(Value::Object(out))
}

/// 3. `POST /maestro/excel-dashboard` (função pura).
async fn excel_dashboard(body: Option<Json<Value>>) -> Json<Value> {
    let body = body_value(body);
    let object = body.as_object();
    let title = match object.and_then(|map| map.get("title")) {
        Some(value) if js_truthy(value) => value.clone(),
        _ => Value::String("Dashboard da Planilha".to_owned()),
    };
    let label_key = string_or(object.and_then(|map| map.get("labelKey")), "label");
    let value_key = string_or(object.and_then(|map| map.get("valueKey")), "value");
    let rows: Vec<Value> = match object.and_then(|map| map.get("rows")) {
        Some(Value::Array(rows)) => rows
            .iter()
            .map(|row| {
                if row.is_object() {
                    row.clone()
                } else {
                    // O Express quebraria em null/undefined; objeto vazio mantém
                    // o restante previsível (documentado no plano).
                    Value::Object(Map::new())
                }
            })
            .collect(),
        _ => Vec::new(),
    };

    let mut dashboard =
        build_excel_gen_ui_dashboard(&js_string(&title), &rows, &label_key, &value_key);
    if let Some(map) = dashboard.as_object_mut() {
        map.insert("title".to_owned(), title);
    }
    let mut out = Map::new();
    out.insert("dashboard".to_owned(), dashboard);
    Json(Value::Object(out))
}

/// 5. `POST /offline-brain/query` (só lê).
async fn query_cache(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, MaestroError> {
    let body = body_value(body);
    let question = string_or(body.get("question"), "").trim().to_owned();
    let user_id = session.username;
    let hit = run_read(&state, move |repo| {
        repo.query_semantic_cache(&user_id, &question, SEMANTIC_CACHE_THRESHOLD)
    })
    .await?;
    let mut out = Map::new();
    out.insert(
        "hit".to_owned(),
        hit.map_or(Value::Null, |hit| hit.to_json()),
    );
    Ok(Json(Value::Object(out)))
}

/// 6. `GET /offline-brain/queue` (só lê).
async fn list_queue(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, MaestroError> {
    let user_id = session.username;
    let items = run_read(&state, move |repo| {
        repo.list_pending_sync(&user_id, QUEUE_LIMIT, QUEUE_OFFSET)
    })
    .await?;
    let mut out = Map::new();
    out.insert("items".to_owned(), Value::Array(items));
    Ok(Json(Value::Object(out)))
}

// ------------------------------------------------------------------ escritas

/// 4. `POST /offline-brain/cache` (201).
async fn store_cache(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), MaestroError> {
    let body = body_value(body);
    let question = string_or(body.get("question"), "").trim().to_owned();
    let answer = string_or(body.get("answer"), "").trim().to_owned();
    if question.is_empty() || answer.is_empty() {
        return Err(MaestroError::Detail {
            status: StatusCode::BAD_REQUEST,
            detail: "Pergunta e resposta são obrigatórias.".to_owned(),
        });
    }
    let source_label = string_or(body.get("sourceLabel"), "Cérebro Local")
        .trim()
        .to_owned();
    let user_id = session.username;
    run_write(&state, move |repo| {
        repo.store_semantic_cache(&user_id, &question, &answer, &source_label)
    })
    .await?;
    let mut out = Map::new();
    out.insert("stored".to_owned(), Value::Bool(true));
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
}

/// 7. `POST /offline-brain/queue` (201).
async fn enqueue_action(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), MaestroError> {
    let body = body_value(body);
    let entity_type = string_or(body.get("entityType"), "nota");
    let payload = match body.get("payload") {
        Some(value) if js_truthy(value) => value.clone(),
        _ => Value::Object(Map::new()),
    };
    let user_id = session.username;
    let item = run_write(&state, move |repo| {
        repo.enqueue_offline_action(&user_id, &entity_type, &payload)
    })
    .await?;
    let mut out = Map::new();
    out.insert("item".to_owned(), item);
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
}

/// 8. `POST /offline-brain/sync`.
async fn sync_queue(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, MaestroError> {
    let body = body_value(body);
    let ids: Vec<String> = match body.get("ids") {
        Some(Value::Array(items)) => items.iter().map(js_string).collect(),
        _ => Vec::new(),
    };
    let user_id = session.username;
    let synced = run_write(&state, move |repo| repo.mark_synced(&user_id, &ids)).await?;
    let mut out = Map::new();
    out.insert("syncedCount".to_owned(), Value::from(synced));
    Ok(Json(Value::Object(out)))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";

    const BASE_DDL: &[&str] = &[
        "CREATE TABLE offline_semantic_cache (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            question_norm TEXT NOT NULL,
            answer TEXT NOT NULL,
            source_label TEXT NOT NULL DEFAULT 'Cérebro Local',
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE offline_sync_queue (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            payload_sha256 TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            synced_at TEXT
        )",
    ];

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

    async fn maestro_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.3.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    fn maestro_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "maestro",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn leituras_sem_sessao_respondem_401() {
        let (state, _fixture) = maestro_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/maestro/playbooks"),
            (Method::POST, "/api/v1/maestro/excel-dashboard"),
            (Method::POST, "/api/v1/offline-brain/query"),
            (Method::GET, "/api/v1/offline-brain/queue"),
        ] {
            let response = send(state.clone(), method, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn playbooks_espelham_o_maestro_engine() {
        let (state, _fixture) = maestro_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/maestro/playbooks",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let playbooks = response.json["playbooks"].as_array().unwrap();
        assert_eq!(playbooks.len(), 18);
        assert_eq!(playbooks[0]["id"], "maestro_core");
        assert_eq!(playbooks[0]["autoWebFallback"], true);
    }

    #[tokio::test]
    async fn excel_dashboard_calcula_kpis() {
        let (state, _fixture) = maestro_app().await;
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/maestro/excel-dashboard",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"title":"Vendas","rows":[{"p":"A","v":10},{"p":"B","v":"2.5"}],"labelKey":"p","valueKey":"v"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["dashboard"]["rowCount"], 2);
        assert_eq!(
            response.json["dashboard"]["kpis"][0],
            json!({"label": "Total", "value": "12.50"})
        );

        let defaults = send(
            state,
            Method::POST,
            "/api/v1/maestro/excel-dashboard",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(defaults.json["dashboard"]["title"], "Dashboard da Planilha");
        assert_eq!(defaults.json["dashboard"]["rowCount"], 0);
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = maestro_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for (method, uri, body, expected) in [
            (
                Method::POST,
                "/api/v1/offline-brain/cache",
                Some(r#"{"question":"q","answer":"a"}"#),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/offline-brain/queue",
                Some(r#"{"entityType":"nota"}"#),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/offline-brain/sync",
                Some(r#"{"ids":[]}"#),
                StatusCode::NOT_FOUND,
            ),
        ] {
            let response = send(state.clone(), method.clone(), uri, &auth, body).await;
            assert_eq!(response.status, expected, "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn fluxo_da_cache_e_da_fila_sob_lease() {
        let (state, fixture) = maestro_app().await;
        let (writer, _lease_dir) = maestro_writer(fixture.db.path(), 500);
        let state = state.with_maestro_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let stored = send(
            state.clone(),
            Method::POST,
            "/api/v1/offline-brain/cache",
            &auth,
            Some(r#"{"question":"qual a selic","answer":"15% ao ano","sourceLabel":"BCB"}"#),
        )
        .await;
        assert_eq!(stored.status, StatusCode::CREATED);
        assert_eq!(stored.json, json!({"stored": true}));

        let hit = send(
            state.clone(),
            Method::POST,
            "/api/v1/offline-brain/query",
            &auth,
            Some(r#"{"question":"Qual a SELIC?"}"#),
        )
        .await;
        assert_eq!(hit.status, StatusCode::OK);
        assert_eq!(hit.json["hit"]["answer"], "15% ao ano");
        assert_eq!(hit.json["hit"]["similarity"], 1);

        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/offline-brain/query",
            &auth,
            Some(r#"{"question":"previsão do tempo"}"#),
        )
        .await;
        assert_eq!(missing.json["hit"], Value::Null);

        let enqueued = send(
            state.clone(),
            Method::POST,
            "/api/v1/offline-brain/queue",
            &auth,
            Some(r#"{"entityType":"nota","payload":{"titulo":"rascunho"}}"#),
        )
        .await;
        assert_eq!(enqueued.status, StatusCode::CREATED);
        let item_id = enqueued.json["item"]["id"].as_str().unwrap().to_owned();
        assert_eq!(enqueued.json["item"]["status"], "pending");

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/offline-brain/queue",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.json["items"].as_array().unwrap().len(), 1);

        let synced = send(
            state.clone(),
            Method::POST,
            "/api/v1/offline-brain/sync",
            &auth,
            Some(&format!(r#"{{"ids":["{item_id}"]}}"#)),
        )
        .await;
        assert_eq!(synced.json, json!({"syncedCount": 1}));

        let empty = send(
            state,
            Method::GET,
            "/api/v1/offline-brain/queue",
            &auth,
            None,
        )
        .await;
        assert!(empty.json["items"].as_array().unwrap().is_empty());
    }

    #[tokio::test]
    async fn validacao_400_da_cache_espelha_o_express() {
        let (state, fixture) = maestro_app().await;
        let (writer, _lease_dir) = maestro_writer(fixture.db.path(), 500);
        let state = state.with_maestro_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/offline-brain/cache",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"   ","answer":"a"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json,
            json!({"detail": "Pergunta e resposta são obrigatórias."})
        );
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = maestro_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "maestro",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_maestro_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/offline-brain/queue",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"entityType":"nota"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
