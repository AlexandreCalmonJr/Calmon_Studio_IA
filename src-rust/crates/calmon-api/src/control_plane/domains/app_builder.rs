//! Capacidades de App Builder (ADR-017).
//!
//! Porte de `server/control-plane/capabilities/appBuilder.ts`:
//! `studio.app_builder.list`, `create_blueprint`, `add_screen`, `build_apk` e
//! `preview`.
//!
//! O `serverState.appProjectStore` do Node vive no namespace
//! `app_projects_rust` de `app_state_snapshots` (array de
//! `{blueprint, files, zip_base64, zip_size_bytes}`), o mesmo usado por
//! `routes/studios.rs`. As leituras abrem o banco em modo READ-ONLY; as
//! escritas passam pelo [`DomainWriter`] sob o lease `studios` e usam
//! `StudiosRepository::writable`.
//!
//! `controlPlaneState.appBuilds` continua em memória ([`AppBuilderState`]), mais
//! novo primeiro, com o teto de 100 do Node.
//!
//! Os helpers de geração e empacotamento são os de `routes/studios.rs`
//! (`build_preset_app_blueprint`, `build_app_project_files`, `package_app_zip`),
//! expostos como `pub(crate)` em vez de duplicados.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use calmon_storage::{js_slice, js_string, js_truthy, StorageError, StudiosRepository};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};
use crate::routes::studios::{
    base64_encode, build_app_project_files, build_preset_app_blueprint,
    detect_app_preset_from_prompt, load_app_projects, normalize_app_platform, package_app_zip,
    AppBlueprintSpec, GeneratedProjectFile, APP_PROJECTS_NAMESPACE,
};
use crate::writer::{DomainWriteError, DomainWriter};

/// Mensagem padrão quando o domínio `studios` não tem escritor Rust ligado.
pub const NO_WRITER_MESSAGE: &str =
    "Escritor Rust de studios não configurado (CALMON_RUST_WRITES=studios).";

/// Teto de builds em memória (`controlPlaneState.appBuilds.length = 100`).
pub const MAX_APP_BUILDS: usize = 100;

/// Limite de builds devolvidos por `studio.app_builder.list` (`.slice(0, 20)`).
pub const LIST_BUILDS_LIMIT: usize = 20;

/// Registro de build de app (`AppBuildRecord` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppBuildRecord {
    pub id: String,
    pub app_id: String,
    pub target: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Estado em memória dos builds de apps.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AppBuilderState {
    /// Builds, mais novo primeiro (`controlPlaneState.appBuilds`).
    pub builds: Vec<AppBuildRecord>,
}

impl AppBuilderState {
    /// `appBuilds.unshift(record)` com o corte em 100 do Node.
    pub fn push_build(&mut self, record: AppBuildRecord) {
        self.builds.insert(0, record);
        self.builds.truncate(MAX_APP_BUILDS);
    }

    /// `appBuilds.filter(item => item.id !== id)` do undo.
    pub fn remove_build(&mut self, id: &str) {
        self.builds.retain(|build| build.id != id);
    }
}

/// Estado do domínio `studio.app_builder`: banco, escritor sob lease e builds
/// em memória.
#[derive(Debug, Clone)]
pub struct AppBuilderDomainState {
    /// Caminho do banco compartilhado (leituras diretas, escritas sob lease).
    pub db_path: PathBuf,
    /// Escritor do domínio `studios`; `None` mantém leituras e nega escritas.
    pub writer: Option<Arc<DomainWriter>>,
    /// `controlPlaneState.appBuilds` em memória.
    pub builds: Arc<Mutex<AppBuilderState>>,
}

impl AppBuilderDomainState {
    /// Construtor que espelha os campos públicos do estado.
    pub fn new(db_path: impl Into<PathBuf>, writer: Option<Arc<DomainWriter>>) -> Self {
        Self {
            db_path: db_path.into(),
            writer,
            builds: Arc::new(Mutex::new(AppBuilderState::default())),
        }
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Mensagem clara para banco ausente (mesma do `writer.rs`).
fn missing_database(path: &Path) -> String {
    format!("Banco SQLite não encontrado em {}.", path.display())
}

/// Mensagem para erros do SQLite no domínio `studio.app_builder`.
fn storage_message(err: StorageError) -> String {
    match err {
        StorageError::DatabaseMissing(path) => missing_database(&path),
        other => format!("Falha ao consultar o domínio app_builder no SQLite: {other}"),
    }
}

/// Lê do SQLite em conexão READ-ONLY, fora do runtime assíncrono.
async fn read_with<T, F>(state: &AppBuilderDomainState, op: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&StudiosRepository) -> Result<T, String> + Send + 'static,
{
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        if !db_path.is_file() {
            return Err(missing_database(&db_path));
        }
        let repo = StudiosRepository::read_only(&db_path).map_err(storage_message)?;
        op(&repo)
    })
    .await
    .map_err(|err| format!("Tarefa de leitura de app_builder falhou: {err}"))?
}

/// Executa a escrita sob o lease `studios` (sem escritor → erro claro).
async fn write_with<T, F>(state: &AppBuilderDomainState, op: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&StudiosRepository) -> Result<T, String> + Send + 'static,
{
    let writer = state
        .writer
        .clone()
        .ok_or_else(|| NO_WRITER_MESSAGE.to_owned())?;
    let domain = writer.domain();
    let joined = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            if !db_path.is_file() {
                return Err(missing_database(db_path));
            }
            let repo = StudiosRepository::writable(db_path).map_err(storage_message)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| format!("Tarefa de escrita de app_builder falhou: {err}"))?;
    match joined {
        Ok(value) => Ok(value),
        Err(DomainWriteError::Write(err)) => Err(err.into_api_error(domain).detail),
        Err(DomainWriteError::Domain(message)) => Err(message),
    }
}

fn load_projects(repo: &StudiosRepository) -> Result<Vec<Value>, String> {
    load_app_projects(repo).map_err(storage_message)
}

fn save_projects(repo: &StudiosRepository, items: &[Value], now: &str) -> Result<(), String> {
    repo.save_snapshot(APP_PROJECTS_NAMESPACE, &Value::Array(items.to_vec()), now)
        .map_err(storage_message)
}

fn find_project_index(items: &[Value], app_id: &str) -> Option<usize> {
    items
        .iter()
        .position(|item| item.pointer("/blueprint/id").and_then(Value::as_str) == Some(app_id))
}

fn project_id_of(item: &Value) -> String {
    item.pointer("/blueprint/id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

/// `entry.files.find(file => file.path === 'www/index.html')?.content || ''`.
fn preview_html_of(item: &Value) -> String {
    item.get("files")
        .and_then(Value::as_array)
        .and_then(|files| {
            files
                .iter()
                .find(|file| file.get("path").and_then(Value::as_str) == Some("www/index.html"))
        })
        .and_then(|file| file.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

fn zip_size_of(item: &Value) -> i64 {
    item.get("zip_size_bytes")
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

/// `String(input.title).toLowerCase().replace(/[^a-z0-9]+/g, '-')`.
pub fn screen_slug(title: &str) -> String {
    let lowered = title.to_lowercase();
    let mut out = String::new();
    let mut pending_dash = false;
    for character in lowered.chars() {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            if pending_dash {
                out.push('-');
                pending_dash = false;
            }
            out.push(character);
        } else {
            pending_dash = true;
        }
    }
    if pending_dash {
        out.push('-');
    }
    out
}

/// Linguagem &'static a partir do JSON persistido (`GeneratedProjectFile`).
fn static_language(raw: &str) -> &'static str {
    match raw {
        "html" => "html",
        "json" => "json",
        "javascript" => "javascript",
        "markdown" => "markdown",
        _ => "text",
    }
}

/// Reconstrói os arquivos persistidos em `GeneratedProjectFile`.
fn files_from_item(item: &Value) -> Vec<GeneratedProjectFile> {
    item.get("files")
        .and_then(Value::as_array)
        .map(|files| {
            files
                .iter()
                .filter_map(|file| {
                    let path = file.get("path").and_then(Value::as_str)?.to_owned();
                    let language =
                        static_language(file.get("language").and_then(Value::as_str).unwrap_or(""));
                    let content = file
                        .get("content")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    Some(GeneratedProjectFile {
                        path,
                        language,
                        content,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Registra os cinco handlers do namespace `studio.app_builder` no gateway.
pub fn register(gateway: &mut ToolGateway, state: AppBuilderDomainState) -> AppBuilderDomainState {
    let s = state.clone();
    gateway.register_handler(
        "studio.app_builder.list",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { list(&s, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.app_builder.create_blueprint",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_blueprint(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.app_builder.add_screen",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { add_screen(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.app_builder.build_apk",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { build_apk(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.app_builder.preview",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { preview(&s, &input).await })
        }),
    );

    state
}

/// `studio.app_builder.list`.
async fn list(state: &AppBuilderDomainState, _input: &Value) -> Result<Value, String> {
    let items = read_with(state, |repo| {
        let stored = load_projects(repo)?;
        let items = stored
            .iter()
            .map(|item| {
                let blueprint = item.get("blueprint").cloned().unwrap_or(Value::Null);
                json!({
                    "id": blueprint.get("id").cloned().unwrap_or(Value::Null),
                    "name": blueprint.get("name").cloned().unwrap_or(Value::Null),
                    "platform": blueprint.get("platform").cloned().unwrap_or(Value::Null),
                    "slug": blueprint.get("slug").cloned().unwrap_or(Value::Null),
                    "createdAt": blueprint.get("createdAt").cloned().unwrap_or(Value::Null),
                    "zip_size_bytes": zip_size_of(item),
                })
            })
            .collect::<Vec<_>>();
        Ok(items)
    })
    .await?;
    let builds = {
        let builds_state = lock(&state.builds);
        builds_state
            .builds
            .iter()
            .take(LIST_BUILDS_LIMIT)
            .cloned()
            .map(|build| serde_json::to_value(build).unwrap_or(Value::Null))
            .collect::<Vec<_>>()
    };
    Ok(json!({ "items": items, "builds": builds }))
}

/// `studio.app_builder.create_blueprint`.
async fn create_blueprint(
    state: &AppBuilderDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let prompt = input
        .get("prompt")
        .map(js_string)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let preset_id = match input.get("preset_id") {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    };
    let name = match input.get("name") {
        Some(value) if js_truthy(value) => {
            let trimmed = js_string(value).trim().to_owned();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        _ => None,
    };
    let platform = normalize_app_platform(&match input.get("platform") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "both".to_owned(),
    });
    let accent_color = match input.get("accent_color") {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    };
    let custom_name = name.or_else(|| {
        if prompt.is_empty() {
            None
        } else {
            Some(js_slice(&prompt, 48))
        }
    });
    let preset = preset_id.unwrap_or_else(|| detect_app_preset_from_prompt(&prompt));
    let blueprint: AppBlueprintSpec = build_preset_app_blueprint(
        &preset,
        platform,
        custom_name.as_deref(),
        accent_color.as_deref(),
    );
    let files = build_app_project_files(&blueprint);
    let zip = package_app_zip(&blueprint.slug, &files)
        .map_err(|error| format!("Não foi possível gerar o projeto do aplicativo: {error}"))?;
    let zip_size_bytes = zip.len();
    let preview_html = files
        .iter()
        .find(|file| file.path == "www/index.html")
        .map(|file| file.content.clone())
        .unwrap_or_default();
    let blueprint_json = blueprint.to_json();
    let files_json: Vec<Value> = files.iter().map(GeneratedProjectFile::to_json).collect();
    let stored = json!({
        "blueprint": blueprint_json,
        "files": files_json,
        "zip_base64": base64_encode(&zip),
        "zip_size_bytes": zip_size_bytes,
    });
    let app_id = blueprint.id.clone();
    let id_for_write = app_id.clone();
    let stored_for_write = stored.clone();
    let now = ctx.now_iso();
    write_with(state, move |repo| {
        let mut items = load_projects(repo)?;
        match find_project_index(&items, &id_for_write) {
            Some(index) => items[index] = stored_for_write.clone(),
            None => items.push(stored_for_write.clone()),
        }
        save_projects(repo, &items, &now)
    })
    .await?;

    let undo_state = state.clone();
    let undo_id = app_id.clone();
    let undo_name = blueprint.name.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Excluir app {undo_name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_id = undo_id.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let now = repo.now_iso().map_err(storage_message)?;
                    let mut items = load_projects(repo)?;
                    items.retain(|item| {
                        item.pointer("/blueprint/id").and_then(Value::as_str)
                            != Some(undo_id.as_str())
                    });
                    save_projects(repo, &items, &now)
                })
                .await
            })
        }),
    ));

    Ok(json!({
        "app_id": app_id,
        "name": blueprint.name,
        "platform": blueprint.platform,
        "preview_html": preview_html,
        "file_count": files.len(),
        "zip_size_bytes": zip_size_bytes,
    }))
}

/// `studio.app_builder.add_screen`.
async fn add_screen(
    state: &AppBuilderDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let app_id = input.get("app_id").map(js_string).unwrap_or_default();
    let title = input.get("title").map(js_string).unwrap_or_default();
    let body_html = match input.get("body_html") {
        Some(Value::String(text)) if !text.is_empty() => text.clone(),
        Some(value) if js_truthy(value) => js_string(value),
        _ => "<p>Tela criada pelo assistente.</p>".to_owned(),
    };
    let file_path = format!("www/{}.html", screen_slug(&title));
    let html = format!(
        "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>{title}</title></head><body><main><h1>{title}</h1>{body_html}</main></body></html>"
    );
    let file = json!({
        "path": file_path,
        "language": "html",
        "content": html,
    });

    let app_id_for_write = app_id.clone();
    let file_for_write = file.clone();
    let now = ctx.now_iso();
    let (entry_id, previous_files) = write_with(state, move |repo| {
        let mut items = load_projects(repo)?;
        let index = find_project_index(&items, &app_id_for_write)
            .ok_or_else(|| "App não encontrado.".to_owned())?;
        let previous_files = items[index]
            .get("files")
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new()));
        let entry_id = project_id_of(&items[index]);
        match items[index].get_mut("files").and_then(Value::as_array_mut) {
            Some(files) => files.push(file_for_write),
            None => {
                if let Some(object) = items[index].as_object_mut() {
                    object.insert("files".to_owned(), Value::Array(vec![file_for_write]));
                }
            }
        }
        save_projects(repo, &items, &now)?;
        Ok((entry_id, previous_files))
    })
    .await?;

    let undo_state = state.clone();
    let undo_id = entry_id.clone();
    let undo_files = previous_files.clone();
    let undo_now = ctx.now_iso();
    ctx.register_undo(UndoRegistration::new(
        format!("Remover tela {title}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_id = undo_id.clone();
            let undo_files = undo_files.clone();
            let undo_now = undo_now.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut items = load_projects(repo)?;
                    let Some(index) = find_project_index(&items, &undo_id) else {
                        return Ok(());
                    };
                    if let Some(object) = items[index].as_object_mut() {
                        object.insert("files".to_owned(), undo_files.clone());
                    }
                    save_projects(repo, &items, &undo_now)
                })
                .await
            })
        }),
    ));

    Ok(json!({
        "app_id": entry_id,
        "file_path": file_path,
        "screen_title": title,
    }))
}

/// `studio.app_builder.build_apk`.
async fn build_apk(
    state: &AppBuilderDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let app_id = input.get("app_id").map(js_string).unwrap_or_default();
    let target = match input.get("target") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "both".to_owned(),
    };
    let app_id_for_write = app_id.clone();
    let now = ctx.now_iso();
    let (persisted_app_id, zip_size_bytes) = write_with(state, move |repo| {
        let mut items = load_projects(repo)?;
        let index = find_project_index(&items, &app_id_for_write)
            .ok_or_else(|| "App não encontrado.".to_owned())?;
        let blueprint = items[index]
            .get("blueprint")
            .cloned()
            .unwrap_or(Value::Null);
        let slug = blueprint
            .get("slug")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let files = files_from_item(&items[index]);
        let zip = package_app_zip(&slug, &files)
            .map_err(|error| format!("Não foi possível gerar o projeto do aplicativo: {error}"))?;
        let zip_size_bytes = zip.len();
        let persisted_app_id = project_id_of(&items[index]);
        if let Some(object) = items[index].as_object_mut() {
            object.insert("zip_base64".to_owned(), Value::String(base64_encode(&zip)));
            object.insert("zip_size_bytes".to_owned(), Value::from(zip_size_bytes));
        }
        save_projects(repo, &items, &now)?;
        Ok((persisted_app_id, zip_size_bytes))
    })
    .await?;

    let record = AppBuildRecord {
        id: ctx.ids.make_id("build", ctx.now_ms(), 3),
        app_id: persisted_app_id.clone(),
        target: target.clone(),
        status: "done".to_owned(),
        created_at: ctx.now_iso(),
        updated_at: ctx.now_iso(),
    };
    lock(&state.builds).push_build(record.clone());

    let undo_state = state.clone();
    let undo_build_id = record.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Remover build {}", record.id),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_build_id = undo_build_id.clone();
            Box::pin(async move {
                lock(&undo_state.builds).remove_build(&undo_build_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "build_id": record.id,
        "app_id": record.app_id,
        "target": record.target,
        "zip_size_bytes": zip_size_bytes,
    }))
}

/// `studio.app_builder.preview`.
async fn preview(state: &AppBuilderDomainState, input: &Value) -> Result<Value, String> {
    let app_id = input.get("app_id").map(js_string).unwrap_or_default();
    read_with(state, move |repo| {
        let items = load_projects(repo)?;
        let index =
            find_project_index(&items, &app_id).ok_or_else(|| "App não encontrado.".to_owned())?;
        let item = &items[index];
        Ok(json!({
            "app_id": project_id_of(item),
            "preview_html": preview_html_of(item),
        }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    use calmon_storage::WriterCoordinator;
    use serde_json::json;

    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, TestDb, T0_ISO};
    use crate::control_plane::types::ExecutionStatus;

    struct Fixture {
        db: TestDb,
        _lease_dir: tempfile::TempDir,
        writer: Arc<DomainWriter>,
    }

    fn fixture() -> Fixture {
        let db = TestDb::new();
        db.ensure_snapshots();
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = Arc::new(DomainWriter::new(
            "studios",
            db.path().to_path_buf(),
            Arc::new(WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(500),
        ));
        Fixture {
            db,
            _lease_dir: lease_dir,
            writer,
        }
    }

    fn gateway_with(
        db_path: &Path,
        writer: Option<Arc<DomainWriter>>,
    ) -> (Arc<ToolGateway>, AppBuilderDomainState) {
        let mut gateway = new_gateway();
        let state = register(
            &mut gateway,
            AppBuilderDomainState::new(db_path.to_path_buf(), writer),
        );
        (Arc::new(gateway), state)
    }

    fn persisted_apps(db_path: &Path) -> Vec<Value> {
        let repo = StudiosRepository::read_only(db_path).unwrap();
        load_app_projects(&repo).unwrap()
    }

    #[tokio::test]
    async fn create_list_preview_e_undo() {
        let f = fixture();
        let (gateway, state) = gateway_with(f.db.path(), Some(f.writer.clone()));

        let created = invoke_auto(
            &gateway,
            "studio.app_builder.create_blueprint",
            json!({
                "prompt": "App para controlar minhas vendas na loja",
                "platform": "android",
                "accent_color": "#123456"
            }),
        )
        .await;
        assert_eq!(
            created.status,
            ExecutionStatus::Executed,
            "{:?}",
            created.error
        );
        assert!(created.ok);
        let output = created.output.clone().unwrap();
        let app_id = output["app_id"].as_str().unwrap().to_owned();
        assert!(app_id.starts_with("app_"), "{app_id}");
        assert_eq!(output["name"], "App para controlar minhas vendas na loja");
        assert_eq!(output["platform"], "android");
        assert_eq!(output["file_count"], 5);
        assert!(output["zip_size_bytes"].as_u64().unwrap() > 0);
        assert!(output["preview_html"]
            .as_str()
            .unwrap()
            .contains("<!DOCTYPE html>"));

        let stored = persisted_apps(f.db.path());
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0]["blueprint"]["id"], app_id);
        assert_eq!(stored[0]["blueprint"]["accentColor"], "#123456");
        assert_eq!(stored[0]["blueprint"]["platform"], "android");
        assert!(!stored[0]["zip_base64"].as_str().unwrap().is_empty());
        assert_eq!(
            stored[0]["zip_size_bytes"],
            output["zip_size_bytes"].clone()
        );

        let listed = invoke_auto(&gateway, "studio.app_builder.list", json!({})).await;
        assert!(listed.ok);
        let listed = listed.output.unwrap();
        assert_eq!(listed["items"].as_array().unwrap().len(), 1);
        assert_eq!(listed["items"][0]["id"], app_id);
        assert_eq!(
            listed["items"][0]["name"],
            "App para controlar minhas vendas na loja"
        );
        assert_eq!(listed["items"][0]["platform"], "android");
        assert_eq!(
            listed["items"][0]["slug"],
            "app-para-controlar-minhas-vendas-na-loja"
        );
        assert_eq!(
            listed["items"][0]["zip_size_bytes"],
            output["zip_size_bytes"].clone()
        );
        assert_eq!(listed["builds"], json!([]));

        let preview = invoke_auto(
            &gateway,
            "studio.app_builder.preview",
            json!({ "app_id": app_id }),
        )
        .await;
        assert!(preview.ok, "{:?}", preview.error);
        let preview_output = preview.output.unwrap();
        assert_eq!(preview_output["app_id"], app_id);
        assert_eq!(preview_output["preview_html"], output["preview_html"]);

        let undo = gateway
            .perform_undo(&created.undo_id.expect("undo registrado"))
            .await;
        assert!(undo.ok, "{:?}", undo.error);
        assert!(persisted_apps(f.db.path()).is_empty());
        let empty = invoke_auto(&gateway, "studio.app_builder.list", json!({})).await;
        assert_eq!(empty.output.unwrap()["items"], json!([]));
        let _ = state;
    }

    #[tokio::test]
    async fn create_blueprint_sem_prompt_usa_defaults_do_node() {
        let f = fixture();
        let (gateway, _state) = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.app_builder.create_blueprint",
            json!({ "name": "Meu App" }),
        )
        .await;
        assert!(created.ok, "{:?}", created.error);
        let output = created.output.unwrap();
        assert_eq!(output["name"], "Meu App");
        assert_eq!(output["platform"], "both");
    }

    #[tokio::test]
    async fn add_screen_gera_html_persiste_e_desfaz() {
        let f = fixture();
        let (gateway, _state) = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.app_builder.create_blueprint",
            json!({ "preset_id": "habitos_diarios" }),
        )
        .await;
        assert!(created.ok, "{:?}", created.error);
        let app_id = created.output.unwrap()["app_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let files_before = persisted_apps(f.db.path())[0]["files"]
            .as_array()
            .unwrap()
            .len();

        let added = invoke_auto(
            &gateway,
            "studio.app_builder.add_screen",
            json!({
                "app_id": app_id,
                "title": "Minha Tela!",
                "body_html": "<p>Olá</p>"
            }),
        )
        .await;
        assert!(added.ok, "{:?}", added.error);
        let added_output = added.output.clone().unwrap();
        assert_eq!(added_output["app_id"], app_id);
        assert_eq!(added_output["file_path"], "www/minha-tela-.html");
        assert_eq!(added_output["screen_title"], "Minha Tela!");

        let apps = persisted_apps(f.db.path());
        let files = apps[0]["files"].as_array().unwrap();
        assert_eq!(files.len(), files_before + 1);
        let file = files
            .iter()
            .find(|file| file["path"] == "www/minha-tela-.html")
            .unwrap();
        assert_eq!(file["language"], "html");
        assert_eq!(
            file["content"],
            "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Minha Tela!</title></head><body><main><h1>Minha Tela!</h1><p>Olá</p></main></body></html>"
        );

        let undo = gateway
            .perform_undo(&added.undo_id.expect("undo registrado"))
            .await;
        assert!(undo.ok, "{:?}", undo.error);
        let apps = persisted_apps(f.db.path());
        assert_eq!(apps[0]["files"].as_array().unwrap().len(), files_before);
    }

    #[tokio::test]
    async fn add_screen_sem_body_usa_texto_padrao() {
        let f = fixture();
        let (gateway, _state) = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.app_builder.create_blueprint",
            json!({ "preset_id": "lista_compras" }),
        )
        .await;
        let app_id = created.output.unwrap()["app_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let added = invoke_auto(
            &gateway,
            "studio.app_builder.add_screen",
            json!({ "app_id": app_id, "title": "Tela 2", "body_html": "" }),
        )
        .await;
        assert!(added.ok, "{:?}", added.error);
        assert_eq!(added.output.unwrap()["file_path"], "www/tela-2.html");
        let apps = persisted_apps(f.db.path());
        let file = apps[0]["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|file| file["path"] == "www/tela-2.html")
            .unwrap();
        assert_eq!(
            file["content"],
            "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Tela 2</title></head><body><main><h1>Tela 2</h1><p>Tela criada pelo assistente.</p></main></body></html>"
        );
    }

    #[tokio::test]
    async fn build_apk_reempacota_cria_build_e_desfaz() {
        let f = fixture();
        let (gateway, state) = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.app_builder.create_blueprint",
            json!({ "preset_id": "agenda_servicos" }),
        )
        .await;
        assert!(created.ok, "{:?}", created.error);
        let created_output = created.output.unwrap();
        let app_id = created_output["app_id"].as_str().unwrap().to_owned();

        let built = invoke_auto(
            &gateway,
            "studio.app_builder.build_apk",
            json!({ "app_id": app_id }),
        )
        .await;
        assert_eq!(built.status, ExecutionStatus::Executed, "{:?}", built.error);
        assert!(built.ok);
        let output = built.output.clone().unwrap();
        let build_id = output["build_id"].as_str().unwrap().to_owned();
        assert!(build_id.starts_with("build_"), "{build_id}");
        assert_eq!(output["app_id"], app_id);
        assert_eq!(output["target"], "both");
        assert!(output["zip_size_bytes"].as_u64().unwrap() > 0);

        {
            let state = lock(&state.builds);
            assert_eq!(state.builds.len(), 1);
            assert_eq!(state.builds[0].id, build_id);
            assert_eq!(state.builds[0].app_id, app_id);
            assert_eq!(state.builds[0].target, "both");
            assert_eq!(state.builds[0].status, "done");
            assert_eq!(state.builds[0].created_at, T0_ISO);
            assert_eq!(state.builds[0].updated_at, T0_ISO);
        }
        let stored = persisted_apps(f.db.path());
        assert_eq!(stored[0]["zip_size_bytes"], output["zip_size_bytes"]);

        let listed = invoke_auto(&gateway, "studio.app_builder.list", json!({})).await;
        let listed = listed.output.unwrap();
        assert_eq!(listed["builds"].as_array().unwrap().len(), 1);
        assert_eq!(listed["builds"][0]["id"], build_id);

        let undo = gateway
            .perform_undo(&built.undo_id.expect("undo registrado"))
            .await;
        assert!(undo.ok, "{:?}", undo.error);
        assert!(lock(&state.builds).builds.is_empty());
    }

    #[tokio::test]
    async fn build_apk_respeita_teto_de_100_builds() {
        let f = fixture();
        let (gateway, state) = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.app_builder.create_blueprint",
            json!({ "preset_id": "vendas_loja" }),
        )
        .await;
        let app_id = created.output.unwrap()["app_id"]
            .as_str()
            .unwrap()
            .to_owned();
        {
            let mut state = lock(&state.builds);
            for index in 0..MAX_APP_BUILDS {
                state.builds.push(AppBuildRecord {
                    id: format!("build_old_{index}"),
                    app_id: app_id.clone(),
                    target: "both".to_owned(),
                    status: "done".to_owned(),
                    created_at: T0_ISO.to_owned(),
                    updated_at: T0_ISO.to_owned(),
                });
            }
        }

        let built = invoke_auto(
            &gateway,
            "studio.app_builder.build_apk",
            json!({ "app_id": app_id, "target": "windows" }),
        )
        .await;
        assert!(built.ok, "{:?}", built.error);
        let build_id = built.output.unwrap()["build_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let state = lock(&state.builds);
        assert_eq!(state.builds.len(), MAX_APP_BUILDS);
        assert_eq!(state.builds[0].id, build_id);
        assert!(
            state.builds.iter().all(|item| item.id != "build_old_99"),
            "o mais antigo sai quando passa de 100"
        );
    }

    #[tokio::test]
    async fn erros_de_app_inexistente_e_sem_escritor() {
        let f = fixture();
        let (gateway, _state) = gateway_with(f.db.path(), Some(f.writer.clone()));

        for (capability, input) in [
            (
                "studio.app_builder.add_screen",
                json!({ "app_id": "app_fantasma", "title": "Tela" }),
            ),
            (
                "studio.app_builder.build_apk",
                json!({ "app_id": "app_fantasma" }),
            ),
            (
                "studio.app_builder.preview",
                json!({ "app_id": "app_fantasma" }),
            ),
        ] {
            let result = invoke_auto(&gateway, capability, input).await;
            assert!(!result.ok, "{capability}");
            assert_eq!(result.status, ExecutionStatus::Failed);
            assert_eq!(result.error.as_deref(), Some("App não encontrado."));
        }

        let (no_writer_gateway, _) = gateway_with(f.db.path(), None);
        let created = invoke_auto(
            &no_writer_gateway,
            "studio.app_builder.create_blueprint",
            json!({ "preset_id": "vendas_loja" }),
        )
        .await;
        assert!(!created.ok);
        assert_eq!(created.status, ExecutionStatus::Failed);
        assert_eq!(created.error.as_deref(), Some(NO_WRITER_MESSAGE));
    }

    #[test]
    fn screen_slug_segue_o_replace_do_node() {
        assert_eq!(screen_slug("Minha Tela!"), "minha-tela-");
        assert_eq!(screen_slug("Ação  de   Hoje"), "a-o-de-hoje");
        assert_eq!(screen_slug("123"), "123");
    }
}
