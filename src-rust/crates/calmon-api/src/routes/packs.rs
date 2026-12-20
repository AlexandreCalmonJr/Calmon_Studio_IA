//! Domínio `packs` (server/routes/packsRouter.ts) — Lote H da Fase 4.
//!
//! ## Enumeração das 10 rotas
//!
//! | # | Rota | Auth | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /packs` | `requireAuth` | lê `installed_packs`/`custom_packs` + payload | **migrada** (sem semeadura/hidratação) |
//! | 2 | `GET /packs/updates` | `requireAuth` | idem + `packageVersionEngine` | adiada (version engine) |
//! | 3 | `GET /packs/registry` | `requireAuth` | idem + fetch externo do registry + cache | adiada (rede externa) |
//! | 4 | `POST /packs/:packId/install` | `requireAuth` | grava `installed_packs` + provisiona + persiste snapshots | **migrada sob flag** (núcleo SQLite; provisionamento adiado) |
//! | 5 | `DELETE /packs/:packId` | `requireAuth` | grava `installed_packs` + filtra agentes + provisiona | **migrada sob flag** (idem) |
//! | 6 | `POST /admin/packs/updates/apply` | `requireAuth` + papel | `packageVersionEngine` + provisiona + persiste | adiada (version engine + provisionamento) |
//! | 7 | `GET /admin/packs` | `requireAuth` + papel | lê `custom_packs` + catálogo estático | **migrada** |
//! | 8 | `POST /admin/packs` | `requireAuth` + papel | grava `custom_packs` + `installed_packs` (semeadura) + auditoria | **migrada sob flag** |
//! | 9 | `PUT /admin/packs/:packId` | `requireAuth` + papel | idem 8 | **migrada sob flag** |
//! | 10 | `DELETE /admin/packs/:packId` | `requireAuth` + papel | apaga `custom_packs` + `installed_packs` + filtra `agents_list` + auditoria | **migrada sob flag** |
//!
//! ## Fronteira declarada
//!
//! As rotas 2, 3 e 6 continuam adiadas: `buildVersionReportForUser` depende de
//! `packageVersionEngine.ts` (sem porta Rust) e do provisionamento; o registry
//! faz fetch HTTP externo (o `calmon-api` não depende de cliente HTTP de
//! saída) e grava `pack_registry_cache`.
//!
//! As rotas 1, 4 e 5 reproduzem o corpo JSON do payload, mas NÃO executam
//! `hydrateInstalledPackResourcesForUser`, que PROVISIONA agentes, skills e
//! trilhas em `serverState` e no SQLite (inclusive arquivos do workspace dos
//! agentes) a partir de `MODULE_PACK_CATALOG` + `packageVersionEngine`: isso é
//! estado insubstituível do Node. Em particular, `POST /packs/:packId/install`
//! devolve `provisioned_agents: []` e não reescreve `agents_list`/
//! `skills_list`; a próxima leitura `GET /packs` no Express reexecuta a
//! hidratação idempotente. `GET /packs` é leitura pura: não executa a
//! semeadura de `listInstalledPacks` (devolve a mesma visão da semeadura, sem
//! persistir).
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `packs`: lease → epoch → conexão
//! gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as
//! rotas de escrita não existem aqui e o Express atende como hoje.

use std::collections::HashMap;

use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Extension, Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{
    build_packs_response_payload, default_preinstalled_pack_ids, generated_pack_id,
    get_module_pack_by_id, get_unlocked_tabs_for_packs, merge_catalog_with_custom_packs,
    normalize_pack_slug, official_pack_ids, sanitize_custom_pack_input, summarize_installed_packs,
    PackError, PacksRepository, StorageError,
};
use serde_json::{Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

pub fn router(state: AppState) -> Router<AppState> {
    // As rotas de escrita só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `packs`).
    let writes_enabled = state.packs_writer.is_some();

    // Rotas de pacotes do usuário: o Express só aplica `requireAuth`.
    let mut pack_routes = Router::new().route("/api/v1/packs", get(list_packs));
    if writes_enabled {
        pack_routes = pack_routes
            .route("/api/v1/packs/{pack_id}/install", post(install_pack))
            .route("/api/v1/packs/{pack_id}", delete(uninstall_pack));
    }
    let pack_routes = pack_routes
        // Ordem de execução (de fora para dentro): sessão → CSRF/Origin →
        // senha pendente, como o `requireAuth`.
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_session,
        ));

    // Estúdio de Pacotes: `requireAuth` + `requirePackStudioRole`.
    let mut studio_routes = Router::new().route("/api/v1/admin/packs", get(list_admin_packs));
    if writes_enabled {
        studio_routes = studio_routes
            .route("/api/v1/admin/packs", post(create_admin_pack))
            .route(
                "/api/v1/admin/packs/{pack_id}",
                put(update_admin_pack).delete(delete_admin_pack),
            );
    }
    let studio_routes = studio_routes
        .route_layer(middleware::from_fn(require_pack_studio_role))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(pack_routes).merge(studio_routes)
}

/// `requirePackStudioRole`: admin ou developer; 403 `{detail, code}` sem
/// `error`, como o wrapper da API do Express.
async fn require_pack_studio_role(request: Request, next: Next) -> Response {
    let Some(session) = request.extensions().get::<SessionUser>().cloned() else {
        return ApiError::unauthorized("Sessão não autenticada. Faça login para continuar.")
            .into_response();
    };
    if !matches!(session.role, Role::Admin | Role::Developer) {
        return (
            StatusCode::FORBIDDEN,
            Json(DetailCodeError {
                detail:
                    "Acesso restrito a administradores e desenvolvedores do Estúdio de Pacotes."
                        .to_owned(),
                code: "forbidden".to_owned(),
            }),
        )
            .into_response();
    }
    next.run(request).await
}

/// Erro local: os 400/404/409 de handler saem `{detail, code}` (o wrapper do
/// Express acrescenta o code); [`ApiError`] fica para 401/403/503/500.
enum PacksError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl PacksError {
    fn api_error(status: StatusCode, detail: impl Into<String>) -> Self {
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

impl From<ApiError> for PacksError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl From<PackError> for PacksError {
    fn from(value: PackError) -> Self {
        match value {
            PackError::Message(message) => Self::api_error(StatusCode::BAD_REQUEST, message),
            PackError::Storage(err) => Self::Api(ApiError::internal(format!(
                "Falha ao escrever no domínio packs: {err}"
            ))),
        }
    }
}

impl IntoResponse for PacksError {
    fn into_response(self) -> Response {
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

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, PacksError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para packs.").into()
        })
}

fn storage_error(err: StorageError) -> PacksError {
    tracing::warn!(error = %err, "falha ao consultar packs no SQLite");
    ApiError::internal("Falha ao consultar os dados dos pacotes.").into()
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    use calmon_storage::js_truthy;
    match value {
        Some(value) if js_truthy(value) => calmon_storage::js_string(value),
        _ => fallback.to_owned(),
    }
}

/// 7. `GET /admin/packs`: catálogo de pacotes personalizados + ids oficiais.
async fn list_admin_packs(State(state): State<AppState>) -> Result<Json<Value>, PacksError> {
    let path = storage_path(&state)?;
    let custom_packs = tokio::task::spawn_blocking(move || {
        PacksRepository::read_only(path).and_then(|repo| repo.list_custom_packs())
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de packs falhou: {err}")))?
    .map_err(storage_error)?;

    let mut out = Map::new();
    out.insert("custom_packs".to_owned(), Value::Array(custom_packs));
    out.insert(
        "official_pack_ids".to_owned(),
        Value::Array(official_pack_ids().into_iter().map(Value::String).collect()),
    );
    Ok(Json(Value::Object(out)))
}

/// Executa uma operação de escrita sob lease (`spawn_blocking`: rusqlite é
/// síncrono e a espera pelo lease não pode bloquear o runtime).
async fn run_packs_write<T, F>(state: &AppState, op: F) -> Result<T, PacksError>
where
    T: Send + 'static,
    F: FnOnce(&PacksRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.packs_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de packs não configurado (CALMON_RUST_WRITES=packs).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = PacksRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de packs falhou: {err}")))?
    .map_err(|err| PacksError::Api(err.into_api_error(domain)))
}

fn merge_payload(target: &mut Map<String, Value>, payload: Value) {
    if let Value::Object(payload) = payload {
        for (key, value) in payload {
            target.insert(key, value);
        }
    }
}

/// 8. `POST /admin/packs` (201).
async fn create_admin_pack(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), PacksError> {
    let body = body_value(body);
    let desired_id =
        normalize_pack_slug(&string_or(body.get("id"), &string_or(body.get("name"), "")));
    if official_pack_ids().iter().any(|id| id == &desired_id) {
        return Err(PacksError::api_error(
            StatusCode::CONFLICT,
            "Este identificador pertence a um pacote oficial. Escolha outro ID para o pacote personalizado.",
        ));
    }
    let normalized = sanitize_custom_pack_input(
        &body,
        &session.username,
        &generated_pack_id(crate::auth::now_ms() as u128),
    )?;

    let owner = session.username;
    let to_save = normalized.clone();
    let payload = run_packs_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.save_custom_pack(&to_save, &owner, &now)?;
        build_packs_response_payload(repo, &owner, &now)
    })
    .await?;

    let mut out = Map::new();
    out.insert("pack".to_owned(), normalized);
    merge_payload(&mut out, payload);
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
}

/// 9. `PUT /admin/packs/:packId` (200).
async fn update_admin_pack(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(pack_id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, PacksError> {
    let pack_id = normalize_pack_slug(&pack_id);
    if official_pack_ids().iter().any(|id| id == &pack_id) {
        return Err(PacksError::api_error(
            StatusCode::CONFLICT,
            "Pacotes oficiais são protegidos. Crie um pacote personalizado com outro identificador.",
        ));
    }
    let mut body = body_value(body);
    if let Value::Object(map) = &mut body {
        map.insert("id".to_owned(), Value::String(pack_id));
    } else {
        let mut map = Map::new();
        map.insert("id".to_owned(), Value::String(pack_id));
        body = Value::Object(map);
    }
    let normalized = sanitize_custom_pack_input(
        &body,
        &session.username,
        &generated_pack_id(crate::auth::now_ms() as u128),
    )?;

    let owner = session.username;
    let to_save = normalized.clone();
    let payload = run_packs_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.save_custom_pack(&to_save, &owner, &now)?;
        build_packs_response_payload(repo, &owner, &now)
    })
    .await?;

    let mut out = Map::new();
    out.insert("pack".to_owned(), normalized);
    merge_payload(&mut out, payload);
    Ok(Json(Value::Object(out)))
}

/// 10. `DELETE /admin/packs/:packId` (200/404).
async fn delete_admin_pack(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(pack_id): Path<String>,
) -> Result<Json<Value>, PacksError> {
    let pack_id = normalize_pack_slug(&pack_id);
    let owner = session.username;
    let deleted_id = pack_id.clone();
    let payload = run_packs_write(&state, move |repo| {
        let now = repo.now_iso()?;
        if !repo.delete_custom_pack(&owner, &pack_id, &now)? {
            return Ok(None);
        }
        // serverState.agentsList do Express: filtra os agentes do pacote e
        // persiste o snapshot. Sem snapshot ainda gravado, nada é filtrado.
        if let Some(mut agents) = repo.load_agents_list()? {
            let tag = format!("pack:{pack_id}");
            if let Some(list) = agents.as_array_mut() {
                list.retain(|agent| {
                    agent.get("role").and_then(Value::as_str) == Some("calmon_master")
                        || agent.get("template_id").and_then(Value::as_str) != Some(tag.as_str())
                });
            }
            repo.save_agents_list(&agents, &now)?;
        }
        build_packs_response_payload(repo, &owner, &now).map(Some)
    })
    .await?;

    let Some(payload) = payload else {
        return Err(PacksError::api_error(
            StatusCode::NOT_FOUND,
            "Pacote personalizado não encontrado.",
        ));
    };
    let mut out = Map::new();
    out.insert("deleted_pack_id".to_owned(), Value::String(deleted_id));
    merge_payload(&mut out, payload);
    Ok(Json(Value::Object(out)))
}

// ------------------------------------------------- pacotes do usuário

/// `INSERT … ON CONFLICT` de `installPackRecord` (`packsRepo.ts`).
const INSTALL_PACK_SQL: &str = "INSERT INTO installed_packs \
     (owner_user_id, pack_id, version, is_installed, installed_at, updated_at) \
     VALUES (?1, ?2, ?3, 1, ?4, ?4) \
     ON CONFLICT(owner_user_id, pack_id) DO UPDATE SET \
       version = excluded.version, \
       is_installed = 1, \
       installed_at = excluded.installed_at, \
       updated_at = excluded.updated_at";

/// Contagem usada por `uninstallPackRecord` para decidir UPDATE × INSERT.
const COUNT_INSTALLED_SQL: &str = "SELECT COUNT(*) FROM installed_packs \
     WHERE owner_user_id = ?1 AND pack_id = ?2";

const MARK_UNINSTALLED_SQL: &str = "UPDATE installed_packs \
     SET is_installed = 0, updated_at = ?1 \
     WHERE owner_user_id = ?2 AND pack_id = ?3";

const INSERT_UNINSTALLED_SQL: &str = "INSERT INTO installed_packs \
     (owner_user_id, pack_id, version, is_installed, installed_at, updated_at) \
     VALUES (?1, ?2, '1.0.0', 0, ?3, ?3)";

/// `listInstalledPacks` SEM a semeadura de `ensureDefaultPacksSeeded`: o Axum
/// não escreve em leitura. Dono ainda sem linhas recebe a MESMA visão que a
/// semeadura criaria (defaults do catálogo), sem persistir nada.
fn installed_packs_view(
    repo: &PacksRepository,
    owner: &str,
    now: &str,
) -> Result<Vec<Value>, StorageError> {
    // Mesma condição de `ensureDefaultPacksSeeded`: conta TODAS as linhas do
    // dono (inclusive desinstaladas), não só as ativas.
    let total: i64 = repo.connection().query_row(
        "SELECT COUNT(*) FROM installed_packs WHERE owner_user_id = ?1",
        [owner],
        |row| row.get(0),
    )?;
    let mut stmt = repo.connection().prepare_cached(
        "SELECT pack_id, version, installed_at FROM installed_packs \
         WHERE owner_user_id = ?1 AND is_installed = 1 \
         ORDER BY installed_at ASC",
    )?;
    let rows = stmt.query_map([owner], |row| {
        let mut map = Map::new();
        map.insert("pack_id".to_owned(), Value::String(row.get(0)?));
        map.insert("version".to_owned(), Value::String(row.get(1)?));
        map.insert("installed_at".to_owned(), Value::String(row.get(2)?));
        Ok(Value::Object(map))
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    if total == 0 {
        for pack_id in default_preinstalled_pack_ids() {
            let version = get_module_pack_by_id(&pack_id, &[])
                .and_then(|pack| pack["version"].as_str().map(str::to_owned))
                .unwrap_or_else(|| "1.0.0".to_owned());
            let mut map = Map::new();
            map.insert("pack_id".to_owned(), Value::String(pack_id));
            map.insert("version".to_owned(), Value::String(version));
            map.insert("installed_at".to_owned(), Value::String(now.to_owned()));
            out.push(Value::Object(map));
        }
    }
    Ok(out)
}

/// `buildPacksResponsePayload` (parte pura) com [`installed_packs_view`] no
/// lugar de `listInstalledPacks`: mesma forma de
/// [`build_packs_response_payload`], sem semeadura nem hidratação.
fn packs_payload_without_seeding(
    repo: &PacksRepository,
    owner: &str,
    now: &str,
) -> Result<Value, StorageError> {
    let installed = installed_packs_view(repo, owner, now)?;
    let custom_packs = repo.list_custom_packs()?;
    let installed_map: HashMap<String, Value> = installed
        .iter()
        .filter_map(|record| {
            record["pack_id"]
                .as_str()
                .map(|id| (id.to_owned(), record.clone()))
        })
        .collect();
    let installed_ids: Vec<String> = installed
        .iter()
        .filter_map(|record| record["pack_id"].as_str().map(str::to_owned))
        .collect();

    let packs = merge_catalog_with_custom_packs(&custom_packs)
        .into_iter()
        .map(|pack| {
            let id = pack["id"].as_str().unwrap_or_default().to_owned();
            let record = installed_map.get(&id);
            let mut map = pack.as_object().cloned().unwrap_or_default();
            map.insert("installed".to_owned(), Value::Bool(record.is_some()));
            map.insert(
                "installed_version".to_owned(),
                record
                    .and_then(|record| record.get("version"))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            map.insert(
                "installed_at".to_owned(),
                record
                    .and_then(|record| record.get("installed_at"))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            Value::Object(map)
        })
        .collect::<Vec<_>>();

    let mut payload = Map::new();
    payload.insert("packs".to_owned(), Value::Array(packs));
    payload.insert(
        "custom_packs".to_owned(),
        Value::Array(custom_packs.clone()),
    );
    payload.insert(
        "installed_pack_ids".to_owned(),
        Value::Array(installed_ids.iter().cloned().map(Value::String).collect()),
    );
    payload.insert(
        "unlocked_tabs".to_owned(),
        Value::Array(
            get_unlocked_tabs_for_packs(&installed_ids, &custom_packs)
                .into_iter()
                .map(Value::String)
                .collect(),
        ),
    );
    payload.insert(
        "summary".to_owned(),
        summarize_installed_packs(&installed_ids, &custom_packs),
    );
    Ok(Value::Object(payload))
}

/// `BEGIN IMMEDIATE` … `COMMIT`, com `ROLLBACK` quando a operação falha.
fn in_immediate_tx<T>(
    repo: &PacksRepository,
    op: impl FnOnce() -> Result<T, StorageError>,
) -> Result<T, StorageError> {
    repo.connection().execute_batch("BEGIN IMMEDIATE")?;
    match op() {
        Ok(value) => {
            repo.connection().execute_batch("COMMIT")?;
            Ok(value)
        }
        Err(error) => {
            let _ = repo.connection().execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

/// 1. `GET /packs` (200): catálogo mesclado com os instalados do dono.
async fn list_packs(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, PacksError> {
    let path = storage_path(&state)?;
    let owner = session.username;
    let payload = tokio::task::spawn_blocking(move || {
        let repo = PacksRepository::read_only(path)?;
        let now = repo.now_iso()?;
        packs_payload_without_seeding(&repo, &owner, &now)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de packs falhou: {err}")))?
    .map_err(storage_error)?;
    Ok(Json(payload))
}

/// 4. `POST /packs/:packId/install` (200/404).
///
/// Migra o núcleo persistível (`installed_packs` + auditoria). O
/// provisionamento de agentes/skills/trilhas e a persistência de
/// `agents_list`/`skills_list` do Express ficam de fora (estado do Node):
/// `provisioned_agents` sai vazio e a próxima leitura `GET /packs` no Express
/// reidrata.
async fn install_pack(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(pack_id): Path<String>,
) -> Result<Json<Value>, PacksError> {
    let owner = session.username;
    let pack_id = pack_id.trim().to_owned();
    let outcome = run_packs_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let custom_packs = repo.list_custom_packs()?;
        let Some(pack) = get_module_pack_by_id(&pack_id, &custom_packs) else {
            return Ok(None);
        };
        let id = pack["id"].as_str().unwrap_or_default().to_owned();
        let version = pack["version"].as_str().unwrap_or("1.0.0").to_owned();
        let payload = in_immediate_tx(repo, || {
            repo.ensure_default_packs_seeded(&owner, &now)?;
            repo.connection().execute(
                INSTALL_PACK_SQL,
                (owner.as_str(), id.as_str(), version.as_str(), now.as_str()),
            )?;
            repo.append_audit_log(
                "module_pack.installed",
                &owner,
                &id,
                &format!("Pacote modular {id} v{version} instalado."),
                &now,
            )?;
            build_packs_response_payload(repo, &owner, &now)
        })?;
        Ok(Some((id, payload)))
    })
    .await?;

    let Some((id, payload)) = outcome else {
        return Err(PacksError::api_error(
            StatusCode::NOT_FOUND,
            "Pacote modular não encontrado no catálogo.",
        ));
    };
    let mut out = Map::new();
    out.insert("pack_id".to_owned(), Value::String(id));
    out.insert("installed".to_owned(), Value::Bool(true));
    // O Express lista aqui os agentes recém-provisionados; sem provisionamento
    // no Axum a lista é vazia (ver a fronteira declarada no cabeçalho).
    out.insert("provisioned_agents".to_owned(), Value::Array(Vec::new()));
    merge_payload(&mut out, payload);
    Ok(Json(Value::Object(out)))
}

/// 5. `DELETE /packs/:packId` (200/404).
///
/// Desmarca o pacote em `installed_packs` (ou grava `is_installed = 0`),
/// registra auditoria e filtra o snapshot `agents_list` como o Express. O
/// provisionamento incidental da hidratação não é executado.
async fn uninstall_pack(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(pack_id): Path<String>,
) -> Result<Json<Value>, PacksError> {
    let owner = session.username;
    let pack_id = pack_id.trim().to_owned();
    let outcome = run_packs_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let custom_packs = repo.list_custom_packs()?;
        let Some(pack) = get_module_pack_by_id(&pack_id, &custom_packs) else {
            return Ok(None);
        };
        let id = pack["id"].as_str().unwrap_or_default().to_owned();
        let payload = in_immediate_tx(repo, || {
            repo.ensure_default_packs_seeded(&owner, &now)?;
            let existing: i64 = repo.connection().query_row(
                COUNT_INSTALLED_SQL,
                (owner.as_str(), id.as_str()),
                |row| row.get(0),
            )?;
            if existing > 0 {
                repo.connection().execute(
                    MARK_UNINSTALLED_SQL,
                    (now.as_str(), owner.as_str(), id.as_str()),
                )?;
            } else {
                repo.connection().execute(
                    INSERT_UNINSTALLED_SQL,
                    (owner.as_str(), id.as_str(), now.as_str()),
                )?;
            }
            repo.append_audit_log(
                "module_pack.uninstalled",
                &owner,
                &id,
                &format!("Pacote modular {id} removido da navegação ativa."),
                &now,
            )?;
            // serverState.agentsList do Express: filtra os agentes do pacote e
            // persiste o snapshot (quando já existe um gravado).
            if let Some(mut agents) = repo.load_agents_list()? {
                let tag = format!("pack:{id}");
                if let Some(list) = agents.as_array_mut() {
                    list.retain(|agent| {
                        agent.get("role").and_then(Value::as_str) == Some("calmon_master")
                            || agent.get("template_id").and_then(Value::as_str)
                                != Some(tag.as_str())
                    });
                }
                repo.save_agents_list(&agents, &now)?;
            }
            build_packs_response_payload(repo, &owner, &now)
        })?;
        Ok(Some((id, payload)))
    })
    .await?;

    let Some((id, payload)) = outcome else {
        return Err(PacksError::api_error(
            StatusCode::NOT_FOUND,
            "Pacote modular não encontrado no catálogo.",
        ));
    };
    let mut out = Map::new();
    out.insert("pack_id".to_owned(), Value::String(id));
    out.insert("installed".to_owned(), Value::Bool(false));
    merge_payload(&mut out, payload);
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
        "CREATE TABLE installed_packs (
            owner_user_id TEXT NOT NULL,
            pack_id TEXT NOT NULL,
            version TEXT NOT NULL DEFAULT '1.0.0',
            is_installed INTEGER NOT NULL DEFAULT 1,
            installed_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (owner_user_id, pack_id)
        )",
        "CREATE TABLE custom_packs (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            tagline TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'desenvolvimento',
            version TEXT NOT NULL DEFAULT '1.0.0',
            accent_color TEXT NOT NULL DEFAULT '#6366f1',
            definition_json TEXT NOT NULL,
            created_by TEXT NOT NULL DEFAULT 'admin',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE audit_logs (
            id TEXT PRIMARY KEY,
            action TEXT NOT NULL,
            actor TEXT NOT NULL DEFAULT 'system',
            resource TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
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

    async fn packs_app() -> (AppState, Fixture) {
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

    fn packs_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "packs",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn leitura_sem_sessao_responde_401() {
        let (state, _fixture) = packs_app().await;
        let response = send(state, Method::GET, "/api/v1/admin/packs", &[], None).await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        assert!(response.json.get("error").is_none());
    }

    #[tokio::test]
    async fn leitura_exige_papel_do_estudio() {
        let (state, _fixture) = packs_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/admin/packs",
            &[("x-calmon-session", "sess-carla")],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.json,
            json!({
                "detail": "Acesso restrito a administradores e desenvolvedores do Estúdio de Pacotes.",
                "code": "forbidden",
            })
        );
    }

    #[tokio::test]
    async fn leitura_devolve_customizados_e_ids_oficiais() {
        let (state, fixture) = packs_app().await;
        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        let now = "2026-01-01T00:00:00.000Z";
        let saved = repo
            .upsert_custom_pack(
                "admin",
                &json!({"id": "pacote_leitura", "name": "Pacote Leitura"}),
                now,
                "pack_x",
            )
            .unwrap();
        assert_eq!(saved["id"], "pacote_leitura");

        let response = send(
            state,
            Method::GET,
            "/api/v1/admin/packs",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["custom_packs"][0]["id"], "pacote_leitura");
        assert!(response.json["official_pack_ids"]
            .as_array()
            .unwrap()
            .contains(&json!("engineering_architecture")));
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = packs_app().await;
        let session = [("x-calmon-session", SESSION)];
        let create = send(
            state.clone(),
            Method::POST,
            "/api/v1/admin/packs",
            &session,
            Some(r#"{"name":"Pacote"}"#),
        )
        .await;
        assert_eq!(create.status, StatusCode::METHOD_NOT_ALLOWED);
        for method in [Method::PUT, Method::DELETE] {
            let response = send(
                state.clone(),
                method.clone(),
                "/api/v1/admin/packs/pacote_x",
                &session,
                (method == Method::PUT).then_some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method}");
        }
    }

    #[tokio::test]
    async fn crud_admin_sob_lease_quando_o_escritor_existe() {
        let (state, fixture) = packs_app().await;
        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/admin/packs",
            &auth,
            Some(r#"{"id":"pacote_novo","name":"Pacote Novo","tabs":["coding"]}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["pack"]["id"], "pacote_novo");
        assert_eq!(created.json["pack"]["tabs"], json!(["coding"]));
        assert!(created.json["packs"].as_array().unwrap().len() > 5);
        assert_eq!(created.json["summary"]["installedCount"], 1);

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/admin/packs",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.json["custom_packs"].as_array().unwrap().len(), 1);

        let updated = send(
            state.clone(),
            Method::PUT,
            "/api/v1/admin/packs/pacote_novo",
            &auth,
            Some(r#"{"name":"Pacote Editado","tabs":["skills"]}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["pack"]["name"], "Pacote Editado");
        assert_eq!(updated.json["pack"]["tabs"], json!(["skills"]));

        // Snapshot de agentes com um agente do pacote e um agente mestre.
        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        repo.save_agents_list(
            &json!([
                {"role":"agente_pack","template_id":"pack:pacote_novo"},
                {"role":"calmon_master","template_id":"pack:pacote_novo"},
                {"role":"outro","template_id":"pack:outro"}
            ]),
            "2026-01-01T00:00:00.000Z",
        )
        .unwrap();

        let deleted = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/admin/packs/pacote_novo",
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json["deleted_pack_id"], "pacote_novo");
        assert!(deleted.json["custom_packs"].as_array().unwrap().is_empty());
        let agents = repo.load_agents_list().unwrap().unwrap();
        let roles: Vec<&str> = agents
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|agent| agent["role"].as_str())
            .collect();
        assert_eq!(roles, vec!["calmon_master", "outro"]);

        let missing = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/admin/packs/pacote_novo",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json["detail"],
            "Pacote personalizado não encontrado."
        );
        assert_eq!(missing.json["code"], "not_found");
        assert!(missing.json.get("error").is_none());
    }

    #[tokio::test]
    async fn validacoes_409_e_400_espelham_o_express() {
        let (state, fixture) = packs_app().await;
        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let official = send(
            state.clone(),
            Method::POST,
            "/api/v1/admin/packs",
            &auth,
            Some(r#"{"id":"engineering_architecture","name":"Engenharia"}"#),
        )
        .await;
        assert_eq!(official.status, StatusCode::CONFLICT);
        assert_eq!(official.json["code"], "api_error");

        let protected = send(
            state.clone(),
            Method::PUT,
            "/api/v1/admin/packs/fullstack_dev",
            &auth,
            Some(r#"{"name":"Dev"}"#),
        )
        .await;
        assert_eq!(protected.status, StatusCode::CONFLICT);
        assert_eq!(
            protected.json["detail"],
            "Pacotes oficiais são protegidos. Crie um pacote personalizado com outro identificador."
        );

        let invalid = send(
            state,
            Method::POST,
            "/api/v1/admin/packs",
            &auth,
            Some(r#"{"name":"ab"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json["detail"],
            "Informe um nome de pacote com pelo menos 3 caracteres."
        );
        assert_eq!(invalid.json["code"], "api_error");
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = packs_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "packs",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_packs_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/admin/packs",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"name":"Bloqueado"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }

    // ------------------------------------------------ pacotes do usuário

    #[tokio::test]
    async fn rotas_de_pacotes_sem_sessao_responde_401() {
        let (state, fixture) = packs_app().await;
        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        for (method, uri) in [
            (Method::GET, "/api/v1/packs"),
            (
                Method::POST,
                "/api/v1/packs/engineering_architecture/install",
            ),
            (Method::DELETE, "/api/v1/packs/engineering_architecture"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn leitura_de_packs_devolve_catalogo_e_defaults_sem_semear() {
        let (state, fixture) = packs_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/packs",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let packs = response.json["packs"].as_array().unwrap();
        assert!(packs.len() >= 5);
        assert!(response.json["installed_pack_ids"]
            .as_array()
            .unwrap()
            .contains(&json!("creative_productivity")));
        assert_eq!(response.json["summary"]["installedCount"], 1);
        let default_pack = packs
            .iter()
            .find(|pack| pack["id"] == "creative_productivity")
            .unwrap();
        assert_eq!(default_pack["installed"], json!(true));
        assert!(default_pack["installed_at"].is_string());

        // A leitura NÃO persiste a semeadura (`ensureDefaultPacksSeeded`).
        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        let total: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM installed_packs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 0);
    }

    #[tokio::test]
    async fn leitura_de_packs_nao_exige_papel_do_estudio() {
        let (state, _fixture) = packs_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/packs",
            &[("x-calmon-session", "sess-carla")],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
    }

    #[tokio::test]
    async fn leitura_de_packs_reflete_instalados_do_dono() {
        let (state, fixture) = packs_app().await;
        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute(
                "INSERT INTO installed_packs
                    (owner_user_id, pack_id, version, is_installed, installed_at, updated_at)
                 VALUES ('ana', 'engineering_architecture', '1.2.0', 1,
                         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        drop(repo);

        let response = send(
            state,
            Method::GET,
            "/api/v1/packs",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["installed_pack_ids"],
            json!(["engineering_architecture"])
        );
        assert_eq!(response.json["summary"]["installedCount"], 1);
        let pack = response.json["packs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|pack| pack["id"] == "engineering_architecture")
            .unwrap();
        assert_eq!(pack["installed_version"], "1.2.0");
        assert_eq!(pack["installed"], json!(true));
    }

    #[tokio::test]
    async fn leitura_de_packs_sem_storage_responde_503() {
        let state = AppState::new("4.3.0");
        let response = send(
            state,
            Method::GET,
            "/api/v1/packs",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn leitura_de_packs_com_linha_desinstalada_nao_semeia_defaults() {
        let (state, fixture) = packs_app().await;
        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute(
                "INSERT INTO installed_packs
                    (owner_user_id, pack_id, version, is_installed, installed_at, updated_at)
                 VALUES ('ana', 'engineering_architecture', '1.0.0', 0,
                         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        drop(repo);

        let response = send(
            state,
            Method::GET,
            "/api/v1/packs",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        // Como no Node: `ensureDefaultPacksSeeded` só semeia com o dono sem
        // NENHUMA linha; uma linha desinstalada não vira default instalado.
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["installed_pack_ids"], json!([]));
    }

    #[tokio::test]
    async fn instalacao_de_pacote_desconhecido_responde_404() {
        let (state, fixture) = packs_app().await;
        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/packs/pacote_inexistente/install",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
        assert_eq!(
            response.json["detail"],
            "Pacote modular não encontrado no catálogo."
        );
        assert_eq!(response.json["code"], "not_found");
        assert!(response.json.get("error").is_none());
    }

    #[tokio::test]
    async fn instalacao_de_pacote_sob_lease_persiste_e_devolve_payload() {
        let (state, fixture) = packs_app().await;
        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/packs/engineering_architecture/install",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["pack_id"], "engineering_architecture");
        assert_eq!(response.json["installed"], json!(true));
        // O provisionamento do Node não é executado pelo Axum.
        assert_eq!(response.json["provisioned_agents"], json!([]));
        assert!(response.json["installed_pack_ids"]
            .as_array()
            .unwrap()
            .contains(&json!("engineering_architecture")));
        // Default semeado + o pacote instalado.
        assert_eq!(response.json["summary"]["installedCount"], 2);

        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        let (version, is_installed): (String, i64) = repo
            .connection()
            .query_row(
                "SELECT version, is_installed FROM installed_packs
                 WHERE owner_user_id = 'ana' AND pack_id = 'engineering_architecture'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(is_installed, 1);
        assert!(!version.is_empty());
        let audits: i64 = repo
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM audit_logs
                 WHERE action = 'module_pack.installed'
                   AND resource = 'engineering_architecture'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(audits, 1);
        // Sem provisionamento, o snapshot de agentes não é criado.
        assert!(repo.load_agents_list().unwrap().is_none());
    }

    #[tokio::test]
    async fn instalacao_de_pacote_customizado_usa_o_catalogo_do_banco() {
        let (state, fixture) = packs_app().await;
        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        repo.upsert_custom_pack(
            "admin",
            &json!({"id": "pacote_custom", "name": "Pacote Custom"}),
            "2026-01-01T00:00:00.000Z",
            "pack_x",
        )
        .unwrap();
        drop(repo);

        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/packs/pacote_custom/install",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["pack_id"], "pacote_custom");
        assert!(response.json["installed_pack_ids"]
            .as_array()
            .unwrap()
            .contains(&json!("pacote_custom")));
    }

    #[tokio::test]
    async fn desinstalacao_de_pacote_desconhecido_responde_404() {
        let (state, fixture) = packs_app().await;
        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let response = send(
            state,
            Method::DELETE,
            "/api/v1/packs/pacote_inexistente",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
        assert_eq!(
            response.json["detail"],
            "Pacote modular não encontrado no catálogo."
        );
    }

    #[tokio::test]
    async fn desinstalacao_sob_lease_desmarca_e_filtra_agentes() {
        let (state, fixture) = packs_app().await;
        let now = "2026-01-01T00:00:00.000Z";
        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute(
                "INSERT INTO installed_packs
                    (owner_user_id, pack_id, version, is_installed, installed_at, updated_at)
                 VALUES ('ana', 'engineering_architecture', '1.0.0', 1, ?1, ?1)",
                [now],
            )
            .unwrap();
        repo.save_agents_list(
            &json!([
                {"role":"agente_pack","template_id":"pack:engineering_architecture"},
                {"role":"calmon_master","template_id":"pack:engineering_architecture"},
                {"role":"outro","template_id":"pack:outro"}
            ]),
            now,
        )
        .unwrap();
        drop(repo);

        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let response = send(
            state,
            Method::DELETE,
            "/api/v1/packs/engineering_architecture",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["pack_id"], "engineering_architecture");
        assert_eq!(response.json["installed"], json!(false));
        assert_eq!(response.json["installed_pack_ids"], json!([]));

        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        let is_installed: i64 = repo
            .connection()
            .query_row(
                "SELECT is_installed FROM installed_packs
                 WHERE owner_user_id = 'ana' AND pack_id = 'engineering_architecture'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(is_installed, 0);
        let agents = repo.load_agents_list().unwrap().unwrap();
        let roles: Vec<&str> = agents
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|agent| agent["role"].as_str())
            .collect();
        assert_eq!(roles, vec!["calmon_master", "outro"]);
        let audits: i64 = repo
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM audit_logs
                 WHERE action = 'module_pack.uninstalled'
                   AND resource = 'engineering_architecture'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(audits, 1);
    }

    #[tokio::test]
    async fn desinstalacao_sem_registro_grava_linha_desmarcada() {
        let (state, fixture) = packs_app().await;
        let (writer, _lease_dir) = packs_writer(fixture.db.path(), 500);
        let state = state.with_packs_writer(writer);
        let response = send(
            state,
            Method::DELETE,
            "/api/v1/packs/engineering_architecture",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        // A semeadura de defaults roda antes, como no Node.
        assert!(response.json["installed_pack_ids"]
            .as_array()
            .unwrap()
            .contains(&json!("creative_productivity")));

        let repo = calmon_storage::PacksRepository::writable(fixture.db.path()).unwrap();
        let is_installed: i64 = repo
            .connection()
            .query_row(
                "SELECT is_installed FROM installed_packs
                 WHERE owner_user_id = 'ana' AND pack_id = 'engineering_architecture'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(is_installed, 0);
    }

    #[tokio::test]
    async fn escritas_de_pacotes_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = packs_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let install = send(
            state.clone(),
            Method::POST,
            "/api/v1/packs/engineering_architecture/install",
            &auth,
            None,
        )
        .await;
        assert_eq!(install.status, StatusCode::NOT_FOUND);
        let uninstall = send(
            state,
            Method::DELETE,
            "/api/v1/packs/engineering_architecture",
            &auth,
            None,
        )
        .await;
        assert_eq!(uninstall.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn escritas_de_pacotes_recusam_lease_ocupado() {
        let (state, fixture) = packs_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "packs",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_packs_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        for (method, uri) in [
            (
                Method::POST,
                "/api/v1/packs/engineering_architecture/install",
            ),
            (Method::DELETE, "/api/v1/packs/engineering_architecture"),
        ] {
            let response = send(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                None,
            )
            .await;
            assert_eq!(
                response.status,
                StatusCode::SERVICE_UNAVAILABLE,
                "{method} {uri}"
            );
            assert_eq!(response.json["code"], "writer_busy");
        }
        held.release().unwrap();
    }
}
