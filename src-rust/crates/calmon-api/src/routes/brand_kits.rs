//! Domínio `brand-kits` (server/routes/brandKitsRouter.ts).
//!
//! ## Enumeração das 5 rotas (todas com `requireAuth`)
//!
//! | # | Rota | Estado Node / SQLite | Corpo/resposta | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /brand-kits` | lê o namespace `brand_kits` | `{kits}` | **migrada** |
//! | 2 | `POST /brand-kits` | grava o namespace | `{kit}`; 201/400 | **migrada sob flag** |
//! | 3 | `PUT /brand-kits/:id` | grava o namespace | `{kit}`; 200/404 | **migrada sob flag** |
//! | 4 | `DELETE /brand-kits/:id` | grava o namespace | `{deleted,id}`; 200/404 | **migrada sob flag** |
//! | 5 | `GET /brand-kits/:id/export` | lê o namespace | `{kit,css,json}`; 200/404 | **migrada** |
//!
//! ## Contrato
//!
//! A lista é global (sem escopo por dono), como `serverState.brandKits` no Node,
//! persistida como JSON em `app_state_snapshots['brand_kits']`. A validação e os
//! clamps são os do router (nome ≤ 80, descrição ≤ 400, 40 cores, 24 linhas
//! tipográficas, 60 componentes, hex inválido vira `#000000`, status inválido
//! vira `Rascunho` na criação, `version` incrementa `v1.N` no PUT e `updatedAt`
//! em ISO). O export devolve o kit, o CSS `--brand-<slug>: <hex>;` e o
//! `JSON.stringify(kit, null, 2)`.
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `brand-kits`: lease → epoch → conexão
//! gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as 3
//! rotas de escrita não existem aqui e o Express atende como hoje.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{BrandKitError, BrandKitsRepository, StorageError};
use serde_json::{json, Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;
use crate::writer::DomainWriteError;

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.brand_kits_writer.is_some();
    let mut routes = Router::new()
        // --- leituras migradas ---
        .route("/api/v1/brand-kits", get(list_kits))
        .route("/api/v1/brand-kits/{id}/export", get(export_kit));
    if writes_enabled {
        routes = routes.route("/api/v1/brand-kits", post(create_kit)).route(
            "/api/v1/brand-kits/{id}",
            put(update_kit).delete(delete_kit),
        );
    }
    // Mesma ordem dos routers de domínio: sessão → CSRF/Origin → senha.
    let routes = routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(routes)
}

/// Erro local: os 400/404 de handler saem `{detail, code}`
/// ([`DetailCodeError`]; o wrapper do Express acrescenta o code);
/// [`ApiError`] fica para 401/403/503/500 e para o corpo JSON inválido.
enum BrandKitsError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        body: DetailCodeError,
    },
}

impl BrandKitsError {
    fn detail(status: StatusCode, code: &str, detail: impl Into<String>) -> Self {
        Self::Detail {
            status,
            body: DetailCodeError {
                detail: detail.into(),
                code: code.to_owned(),
            },
        }
    }
}

impl From<ApiError> for BrandKitsError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl From<BrandKitError> for BrandKitsError {
    fn from(value: BrandKitError) -> Self {
        match value {
            BrandKitError::EmptyName => Self::detail(
                StatusCode::BAD_REQUEST,
                "api_error",
                "Informe o nome do kit.",
            ),
            BrandKitError::Storage(err) => storage_error(err),
        }
    }
}

impl IntoResponse for BrandKitsError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail { status, body } => (status, Json(body)).into_response(),
        }
    }
}

fn not_found(detail: impl Into<String>) -> BrandKitsError {
    BrandKitsError::detail(StatusCode::NOT_FOUND, "not_found", detail)
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, BrandKitsError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para brand-kits.").into()
        })
}

fn storage_error(err: StorageError) -> BrandKitsError {
    tracing::warn!(error = %err, "falha ao consultar brand-kits no SQLite");
    ApiError::internal("Falha ao consultar os dados dos brand kits.").into()
}

/// `express.json()` do Node: só interpreta corpo com Content-Type JSON.
fn is_json_content_type(headers: &HeaderMap) -> bool {
    let Some(raw) = headers.get(header::CONTENT_TYPE) else {
        return false;
    };
    let Ok(raw) = raw.to_str() else {
        return false;
    };
    let essence = raw
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    essence == "application/json"
        || (essence.starts_with("application/") && essence.ends_with("+json"))
}

/// Corpo JSON como `express.json()`: sem Content-Type JSON o corpo é ignorado
/// (`{}`), corpo vazio vira `{}`, e JSON inválido (inclusive a violação de
/// `strict`, que exige objeto ou array) responde 400 no envelope da API.
fn read_body(headers: &HeaderMap, bytes: &[u8]) -> Result<Value, BrandKitsError> {
    if !is_json_content_type(headers) || bytes.is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    let text = String::from_utf8_lossy(bytes);
    let first = text
        .chars()
        .find(|character| !calmon_storage::is_js_whitespace(*character));
    if !matches!(first, Some('{') | Some('[')) {
        return Err(ApiError::bad_request(
            "bad_request",
            "Corpo JSON deve ser um objeto ou array.",
        )
        .into());
    }
    serde_json::from_str(&text).map_err(|err| {
        ApiError::bad_request("bad_request", format!("Corpo JSON inválido: {err}")).into()
    })
}

/// Lê o namespace numa conexão READ-ONLY (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, BrandKitsError>
where
    T: Send + 'static,
    F: FnOnce(&BrandKitsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = BrandKitsRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de brand-kits falhou: {err}")))?
    .map_err(storage_error)
}

/// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, BrandKitsError>
where
    T: Send + 'static,
    F: FnOnce(&BrandKitsRepository) -> Result<T, BrandKitError> + Send + 'static,
{
    let writer = state.brand_kits_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de brand-kits não configurado (CALMON_RUST_WRITES=brand-kits).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = BrandKitsRepository::writable(db_path).map_err(BrandKitError::Storage)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de brand-kits falhou: {err}")))?
    .map_err(|err| match err {
        DomainWriteError::Write(err) => BrandKitsError::Api(err.into_api_error(domain)),
        DomainWriteError::Domain(err) => err.into(),
    })
}

// ------------------------------------------------------------------ leituras

/// 1. `GET /brand-kits`.
async fn list_kits(State(state): State<AppState>) -> Result<Json<Value>, BrandKitsError> {
    let kits = run_read(&state, |repo| repo.list_kits()).await?;
    Ok(Json(json!({ "kits": kits })))
}

/// 5. `GET /brand-kits/:id/export`.
async fn export_kit(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrandKitsError> {
    let payload = run_read(&state, move |repo| repo.export_kit(&id)).await?;
    match payload {
        Some(payload) => Ok(Json(payload)),
        None => Err(not_found("Kit não encontrado.")),
    }
}

// ------------------------------------------------------------------ escritas

/// 2. `POST /brand-kits` (201/400).
async fn create_kit(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<(StatusCode, Json<Value>), BrandKitsError> {
    let body = read_body(&headers, &bytes)?;
    let kit = run_write(&state, move |repo| repo.create_kit(&body)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "kit": kit }))))
}

/// 3. `PUT /brand-kits/:id` (200/404).
async fn update_kit(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<Value>, BrandKitsError> {
    let body = read_body(&headers, &bytes)?;
    let kit = run_write(&state, move |repo| {
        repo.update_kit(&id, &body).map_err(BrandKitError::Storage)
    })
    .await?;
    let Some(kit) = kit else {
        return Err(not_found("Kit não encontrado."));
    };
    Ok(Json(json!({ "kit": kit })))
}

/// 4. `DELETE /brand-kits/:id` (200/404).
async fn delete_kit(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, BrandKitsError> {
    let deleted_id = id.clone();
    let deleted = run_write(&state, move |repo| {
        repo.delete_kit(&id).map_err(BrandKitError::Storage)
    })
    .await?;
    if !deleted {
        return Err(not_found("Kit não encontrado."));
    }
    Ok(Json(json!({ "deleted": true, "id": deleted_id })))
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
    const PENDING_PASSWORD: &str = "sess-dora-troca";

    const BASE_DDL: &[&str] = &["CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )"];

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
        send_with_content_type(state, method, uri, headers, body, Some("application/json")).await
    }

    async fn send_with_content_type(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
        content_type: Option<&str>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = match body {
            Some(raw) => {
                if let Some(content_type) = content_type {
                    builder = builder.header(header::CONTENT_TYPE, content_type);
                }
                builder.body(Body::from(raw.to_owned())).unwrap()
            }
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response { status, json }
    }

    async fn brand_app_with(seed: &[&str]) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        for statement in seed {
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

    async fn brand_app() -> (AppState, Fixture) {
        brand_app_with(&[]).await
    }

    fn brand_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "brand-kits",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn rotas_sem_sessao_respondem_401() {
        let (state, fixture) = brand_app().await;
        // Com o escritor injetado as 5 rotas existem e passam pelo middleware.
        let (writer, _lease_dir) = brand_writer(fixture.db.path(), 500);
        let state = state.with_brand_kits_writer(writer);
        for (method, uri) in [
            (Method::GET, "/api/v1/brand-kits"),
            (Method::POST, "/api/v1/brand-kits"),
            (Method::PUT, "/api/v1/brand-kits/kit_x"),
            (Method::DELETE, "/api/v1/brand-kits/kit_x"),
            (Method::GET, "/api/v1/brand-kits/kit_x/export"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_responde_403() {
        let (state, _fixture) = brand_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/brand-kits",
            &[("x-calmon-session", PENDING_PASSWORD)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "password_change_required");
        assert_eq!(response.json["must_change_password"], true);
    }

    #[tokio::test]
    async fn leitura_devolve_o_namespace_existente_e_exporta() {
        let payload = r##"[{"id":"kit_seed","name":"Semente","status":"Ativo","description":"","version":"v1.4","colors":[{"name":"Primária","role":"acao","hex":"#ff0000"}],"typography":[],"components":[],"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}]"##;
        let seed = format!(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) VALUES ('brand_kits', '{}', '2026-01-01T00:00:00.000Z')",
            payload.replace('\'', "''")
        );
        let (state, _fixture) = brand_app_with(&[&seed]).await;
        let auth = [("x-calmon-session", SESSION)];

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brand-kits",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["kits"][0]["id"], "kit_seed");
        assert_eq!(listed.json["kits"][0]["version"], "v1.4");

        let export = send(
            state.clone(),
            Method::GET,
            "/api/v1/brand-kits/kit_seed/export",
            &auth,
            None,
        )
        .await;
        assert_eq!(export.status, StatusCode::OK);
        assert_eq!(export.json["kit"]["name"], "Semente");
        assert_eq!(
            export.json["css"],
            ":root {\n  --brand-prim-ria: #ff0000;\n}"
        );
        // `JSON.stringify(kit, null, 2)`: string esperada fixa (independe do
        // serializador do próprio teste).
        assert_eq!(
            export.json["json"].as_str().unwrap(),
            r##"{
  "id": "kit_seed",
  "name": "Semente",
  "status": "Ativo",
  "description": "",
  "version": "v1.4",
  "colors": [
    {
      "name": "Primária",
      "role": "acao",
      "hex": "#ff0000"
    }
  ],
  "typography": [],
  "components": [],
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:00.000Z"
}"##
        );

        let missing = send(
            state,
            Method::GET,
            "/api/v1/brand-kits/kit_nada/export",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["detail"], "Kit não encontrado.");
        assert_eq!(missing.json["code"], "not_found");
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = brand_app().await;
        let auth = [("x-calmon-session", SESSION)];
        // POST: o caminho existe (GET), o método não.
        let create = send(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &auth,
            Some(r#"{"name":"Kit"}"#),
        )
        .await;
        assert_eq!(create.status, StatusCode::METHOD_NOT_ALLOWED);
        // PUT/DELETE: o caminho só existe com o escritor ligado.
        for method in [Method::PUT, Method::DELETE] {
            let response = send(
                state.clone(),
                method.clone(),
                "/api/v1/brand-kits/kit_x",
                &auth,
                (method == Method::PUT).then_some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method}");
        }
        // Leitura continua disponível.
        let listed = send(state, Method::GET, "/api/v1/brand-kits", &auth, None).await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json, json!({ "kits": [] }));
    }

    #[tokio::test]
    async fn crud_feliz_sob_lease() {
        let (state, fixture) = brand_app().await;
        let (writer, _lease_dir) = brand_writer(fixture.db.path(), 500);
        let state = state.with_brand_kits_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &auth,
            Some(
                r##"{
                    "name": "  Aurora  ",
                    "description": "marca principal",
                    "status": "Ativo",
                    "colors": [
                        {"name": " Primária ", "role": "acao", "hex": "#AbC"},
                        {"name": "Inválida", "hex": "vermelho"},
                        {"name": "", "hex": "#fff"}
                    ],
                    "typography": [{"label": "Título", "spec": "32/1.2", "sample": "Aa"}],
                    "components": [{"name": "Botão", "kind": "", "files": 2}]
                }"##,
            ),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED, "{:?}", created.json);
        let kit = &created.json["kit"];
        assert_eq!(kit["name"], "Aurora");
        assert_eq!(kit["status"], "Ativo");
        assert_eq!(kit["version"], "v1.0");
        assert_eq!(kit["colors"].as_array().unwrap().len(), 2);
        assert_eq!(kit["colors"][1]["hex"], "#000000");
        assert_eq!(kit["components"][0]["kind"], "UI");
        assert_eq!(kit["components"][0]["files"], 2);
        assert_eq!(kit["createdAt"], kit["updatedAt"]);
        let id = kit["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("kit_"));
        assert_eq!(id.len(), 14);

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brand-kits",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.json["kits"].as_array().unwrap().len(), 1);
        assert_eq!(listed.json["kits"][0]["id"], id.as_str());

        let updated = send(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/brand-kits/{id}"),
            &auth,
            Some(r#"{"name":"Aurora 2","status":"Arquivado","colors":null}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["kit"]["name"], "Aurora 2");
        assert_eq!(updated.json["kit"]["status"], "Arquivado");
        assert_eq!(updated.json["kit"]["colors"], json!([]));
        assert_eq!(updated.json["kit"]["version"], "v1.1");
        assert!(updated.json["kit"]["updatedAt"]
            .as_str()
            .unwrap()
            .ends_with('Z'));

        // Nome vazio mantém o anterior; status inválido é ignorado.
        let kept = send(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/brand-kits/{id}"),
            &auth,
            Some(r#"{"name":"   ","status":"Nada"}"#),
        )
        .await;
        assert_eq!(kept.json["kit"]["name"], "Aurora 2");
        assert_eq!(kept.json["kit"]["status"], "Arquivado");
        assert_eq!(kept.json["kit"]["version"], "v1.2");

        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brand-kits/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, json!({ "deleted": true, "id": id }));
        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brand-kits",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.json, json!({ "kits": [] }));
    }

    #[tokio::test]
    async fn validacao_400_e_404() {
        let (state, fixture) = brand_app().await;
        let (writer, _lease_dir) = brand_writer(fixture.db.path(), 500);
        let state = state.with_brand_kits_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        for body in [r#"{"name":"   "}"#, r#"{}"#] {
            let invalid = send(
                state.clone(),
                Method::POST,
                "/api/v1/brand-kits",
                &auth,
                Some(body),
            )
            .await;
            assert_eq!(invalid.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(invalid.json["detail"], "Informe o nome do kit.");
            assert_eq!(invalid.json["code"], "api_error");
        }

        let update = send(
            state.clone(),
            Method::PUT,
            "/api/v1/brand-kits/kit_nada",
            &auth,
            Some(r#"{"name":"x"}"#),
        )
        .await;
        assert_eq!(update.status, StatusCode::NOT_FOUND);
        assert_eq!(update.json["detail"], "Kit não encontrado.");
        assert_eq!(update.json["code"], "not_found");

        let delete = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/brand-kits/kit_nada",
            &auth,
            None,
        )
        .await;
        assert_eq!(delete.status, StatusCode::NOT_FOUND);
        assert_eq!(delete.json["code"], "not_found");

        // Nada foi persistido pelas tentativas inválidas.
        let listed = send(state, Method::GET, "/api/v1/brand-kits", &auth, None).await;
        assert_eq!(listed.json, json!({ "kits": [] }));
    }

    #[tokio::test]
    async fn corpo_sem_content_type_e_json_invalido() {
        let (state, fixture) = brand_app().await;
        let (writer, _lease_dir) = brand_writer(fixture.db.path(), 500);
        let state = state.with_brand_kits_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        // Sem Content-Type JSON o corpo é ignorado (`express.json`): o POST
        // cai na validação de nome do handler.
        let ignored = send_with_content_type(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &auth,
            Some(r#"{"name":"Kit"}"#),
            Some("text/plain"),
        )
        .await;
        assert_eq!(ignored.status, StatusCode::BAD_REQUEST);
        assert_eq!(ignored.json["detail"], "Informe o nome do kit.");

        // JSON malformado responde no envelope da API, não no texto do Axum.
        let malformed = send(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &auth,
            Some("{"),
        )
        .await;
        assert_eq!(malformed.status, StatusCode::BAD_REQUEST);
        assert_eq!(malformed.json["code"], "bad_request");
        assert!(malformed.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Corpo JSON inválido"));
        assert_eq!(malformed.json["error"], malformed.json["detail"]);

        // `strict` do body-parser: só objeto ou array.
        let scalar = send(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &auth,
            Some("null"),
        )
        .await;
        assert_eq!(scalar.status, StatusCode::BAD_REQUEST);
        assert_eq!(scalar.json["code"], "bad_request");
        assert_eq!(
            scalar.json["detail"],
            "Corpo JSON deve ser um objeto ou array."
        );

        // Corpo vazio com Content-Type JSON vira `{}` (body-parser).
        let empty = send(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &auth,
            Some(""),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(empty.json["detail"], "Informe o nome do kit.");

        // PUT sem Content-Type ignora o corpo mas ainda faz o bump de versão.
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &auth,
            Some(r#"{"name":"Base"}"#),
        )
        .await;
        let id = created.json["kit"]["id"].as_str().unwrap().to_owned();
        let updated = send_with_content_type(
            state,
            Method::PUT,
            &format!("/api/v1/brand-kits/{id}"),
            &auth,
            Some("nome=outro"),
            Some("text/plain"),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["kit"]["name"], "Base");
        assert_eq!(updated.json["kit"]["version"], "v1.1");
    }

    #[tokio::test]
    async fn teto_de_40_kits_via_post() {
        let (state, fixture) = brand_app().await;
        let (writer, _lease_dir) = brand_writer(fixture.db.path(), 500);
        let state = state.with_brand_kits_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        for index in 0..41 {
            let created = send(
                state.clone(),
                Method::POST,
                "/api/v1/brand-kits",
                &auth,
                Some(&format!(r#"{{"name":"kit {index}"}}"#)),
            )
            .await;
            assert_eq!(created.status, StatusCode::CREATED, "kit {index}");
        }
        let listed = send(state, Method::GET, "/api/v1/brand-kits", &auth, None).await;
        let kits = listed.json["kits"].as_array().unwrap();
        assert_eq!(kits.len(), 40);
        // Mais novo primeiro; o mais antigo caiu.
        assert_eq!(kits[0]["name"], "kit 40");
        assert_eq!(kits[39]["name"], "kit 1");
    }

    #[tokio::test]
    async fn csrf_bloqueia_escrita_autenticada_por_cookie() {
        let (state, fixture) = brand_app().await;
        let (writer, _lease_dir) = brand_writer(fixture.db.path(), 500);
        let state = state.with_brand_kits_writer(writer);

        let blocked = send(
            state.clone(),
            Method::POST,
            "/api/v1/brand-kits",
            &[("cookie", "calmon_session=sess-ana")],
            Some(r#"{"name":"Kit"}"#),
        )
        .await;
        assert_eq!(blocked.status, StatusCode::FORBIDDEN);
        assert_eq!(blocked.json["code"], "forbidden");
        assert!(blocked.json.get("error").is_none());

        // Leitura (método seguro) com o mesmo cookie continua liberada.
        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/brand-kits",
            &[("cookie", "calmon_session=sess-ana")],
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);

        // Com o token double-submit a escrita passa.
        let allowed = send(
            state,
            Method::POST,
            "/api/v1/brand-kits",
            &[
                ("cookie", "calmon_session=sess-ana; calmon_csrf=tok"),
                ("x-csrf-token", "tok"),
            ],
            Some(r#"{"name":"Kit"}"#),
        )
        .await;
        assert_eq!(allowed.status, StatusCode::CREATED, "{:?}", allowed.json);
    }

    #[tokio::test]
    async fn lease_ocupado_responde_503() {
        let (state, fixture) = brand_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "brand-kits",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_brand_kits_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/brand-kits",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"name":"Bloqueado"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
