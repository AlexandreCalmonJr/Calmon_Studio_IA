//! Capacidades de Workflows (ADR-017).
//!
//! Porte de `server/control-plane/capabilities/workflows.ts`:
//! `studio.workflows.list`, `create`, `toggle` e `run_now`.
//!
//! - `serverState.savedWorkflows` e `serverState.workflowRuns` vivem nos
//!   namespaces `saved_workflows` e `workflow_runs` de `app_state_snapshots`
//!   ([`WorkflowsRepository`]); leituras sem lease, escritas sob o lease
//!   `workflows`.
//! - `create` usa o mesmo parser determinístico do Node
//!   ([`parse_workflow_prompt_to_graph`]) e põe o fluxo no topo da lista.
//! - `toggle` altera `schedule_enabled` e `updated_at`.
//! - `run_now` NÃO executa IA de verdade (igual ao Node): registra um run
//!   sintético `success` com um passo por nó e atualiza `last_run_at` /
//!   `last_run_status` do fluxo.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use calmon_storage::{
    js_string, js_truthy, parse_workflow_prompt_to_graph, StorageError, WorkflowsRepository,
};
use serde_json::{json, Map, Value};

use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};
use crate::writer::{DomainWriteError, DomainWriter};

/// Mensagem padrão quando o domínio `workflows` não tem escritor Rust ligado.
pub const NO_WRITER_MESSAGE: &str =
    "Escritor Rust de workflows não configurado (CALMON_RUST_WRITES=workflows).";

/// Limite de execuções devolvidas por `studio.workflows.list`
/// (`serverState.workflowRuns.slice(0, 20)`).
pub const LIST_RUNS_LIMIT: usize = 20;

/// Estado do domínio `studio.workflows`: banco compartilhado e escritor.
#[derive(Debug, Clone)]
pub struct WorkflowsDomainState {
    /// Caminho do banco compartilhado (leituras diretas, escritas sob lease).
    pub db_path: PathBuf,
    /// Escritor do domínio `workflows`; `None` mantém leituras e nega escritas.
    pub writer: Option<Arc<DomainWriter>>,
}

impl WorkflowsDomainState {
    /// Construtor que espelha os campos públicos do estado.
    pub fn new(db_path: impl Into<PathBuf>, writer: Option<Arc<DomainWriter>>) -> Self {
        Self {
            db_path: db_path.into(),
            writer,
        }
    }
}

fn missing_database(path: &Path) -> String {
    format!("Banco SQLite não encontrado em {}.", path.display())
}

fn storage_message(err: StorageError) -> String {
    match err {
        StorageError::DatabaseMissing(path) => missing_database(&path),
        other => format!("Falha ao consultar o domínio workflows no SQLite: {other}"),
    }
}

fn is_missing_table(err: &StorageError) -> bool {
    matches!(err, StorageError::Rusqlite(inner) if inner.to_string().contains("no such table"))
}

/// Lê do SQLite em conexão READ-ONLY, fora do runtime assíncrono.
async fn read_with<T, F>(state: &WorkflowsDomainState, op: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&WorkflowsRepository) -> Result<T, String> + Send + 'static,
{
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        if !db_path.is_file() {
            return Err(missing_database(&db_path));
        }
        let repo = WorkflowsRepository::read_only(&db_path).map_err(storage_message)?;
        op(&repo)
    })
    .await
    .map_err(|err| format!("Tarefa de leitura de workflows falhou: {err}"))?
}

/// Executa a escrita sob o lease `workflows` (sem escritor → erro claro).
async fn write_with<T, F>(state: &WorkflowsDomainState, op: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&WorkflowsRepository) -> Result<T, String> + Send + 'static,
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
            let repo = WorkflowsRepository::writable(db_path).map_err(storage_message)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| format!("Tarefa de escrita de workflows falhou: {err}"))?;
    match joined {
        Ok(value) => Ok(value),
        Err(DomainWriteError::Write(err)) => Err(err.into_api_error(domain).detail),
        Err(DomainWriteError::Domain(message)) => Err(message),
    }
}

fn load_workflows(repo: &WorkflowsRepository) -> Result<Vec<Value>, String> {
    match repo.load_workflows() {
        Ok(items) => Ok(items),
        Err(err) if is_missing_table(&err) => Ok(Vec::new()),
        Err(err) => Err(storage_message(err)),
    }
}

fn load_runs(repo: &WorkflowsRepository) -> Result<Vec<Value>, String> {
    match repo.load_runs() {
        Ok(items) => Ok(items),
        Err(err) if is_missing_table(&err) => Ok(Vec::new()),
        Err(err) => Err(storage_message(err)),
    }
}

fn find_workflow_index(workflows: &[Value], id: &str) -> Option<usize> {
    workflows
        .iter()
        .position(|workflow| workflow.get("id").and_then(Value::as_str) == Some(id))
}

/// Registra os quatro handlers do namespace `studio.workflows` no gateway.
pub fn register(gateway: &mut ToolGateway, state: WorkflowsDomainState) -> WorkflowsDomainState {
    let s = state.clone();
    gateway.register_handler(
        "studio.workflows.list",
        Arc::new(move |_input, _ctx| {
            let s = s.clone();
            Box::pin(async move { list(&s).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.workflows.create",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.workflows.toggle",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { toggle(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.workflows.run_now",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { run_now(&s, &ctx, &input).await })
        }),
    );

    state
}

/// `studio.workflows.list`.
async fn list(state: &WorkflowsDomainState) -> Result<Value, String> {
    read_with(state, |repo| {
        let workflows = load_workflows(repo)?;
        let runs = load_runs(repo)?
            .into_iter()
            .take(LIST_RUNS_LIMIT)
            .collect::<Vec<_>>();
        Ok(json!({ "workflows": workflows, "runs": runs }))
    })
    .await
}

/// `studio.workflows.create`.
async fn create(
    state: &WorkflowsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let prompt = input.get("prompt").map(js_string).unwrap_or_default();
    let graph = parse_workflow_prompt_to_graph(&prompt);
    let id = ctx.ids.make_id("wf", ctx.now_ms(), 3);
    let mut map = Map::new();
    map.insert("id".to_owned(), Value::String(id.clone()));
    if let Value::Object(fields) = graph {
        for (key, value) in fields {
            map.insert(key, value);
        }
    }
    let title = match input.get("title") {
        Some(value) if js_truthy(value) => value.clone(),
        _ => map.get("title").cloned().unwrap_or(Value::Null),
    };
    map.insert("title".to_owned(), title);
    map.insert("last_run_at".to_owned(), Value::Null);
    map.insert(
        "last_run_status".to_owned(),
        Value::String("idle".to_owned()),
    );
    let created_at = ctx.now_iso();
    let updated_at = ctx.now_iso();
    map.insert("created_at".to_owned(), Value::String(created_at));
    map.insert("updated_at".to_owned(), Value::String(updated_at));
    let created = Value::Object(map);

    let created_for_write = created.clone();
    let snapshot_now = ctx.now_iso();
    write_with(state, move |repo| {
        let mut workflows = load_workflows(repo)?;
        workflows.insert(0, created_for_write.clone());
        repo.save_workflows_snapshot(&workflows, &snapshot_now)
            .map_err(storage_message)
    })
    .await?;

    let created_title = created.get("title").map(js_string).unwrap_or_default();
    let undo_state = state.clone();
    let undo_id = id.clone();
    let undo_now = ctx.now_iso();
    ctx.register_undo(UndoRegistration::new(
        format!("Excluir workflow {created_title}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_id = undo_id.clone();
            let undo_now = undo_now.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut workflows = load_workflows(repo)?;
                    workflows.retain(|workflow| {
                        workflow.get("id").and_then(Value::as_str) != Some(undo_id.as_str())
                    });
                    repo.save_workflows_snapshot(&workflows, &undo_now)
                        .map_err(storage_message)
                })
                .await
            })
        }),
    ));

    Ok(json!({ "workflow": created }))
}

/// `studio.workflows.toggle`.
async fn toggle(
    state: &WorkflowsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let id = input.get("id").map(js_string).unwrap_or_default();
    let enabled = input.get("enabled").map(js_truthy).unwrap_or(false);
    let id_for_write = id.clone();
    let now = ctx.now_iso();

    let (workflow_id, previous, title) = write_with(state, move |repo| {
        let mut workflows = load_workflows(repo)?;
        let index = find_workflow_index(&workflows, &id_for_write)
            .ok_or_else(|| "Workflow não encontrado.".to_owned())?;
        let workflow = &mut workflows[index];
        let previous = workflow
            .get("schedule_enabled")
            .map(js_truthy)
            .unwrap_or(false);
        if let Some(object) = workflow.as_object_mut() {
            object.insert("schedule_enabled".to_owned(), Value::Bool(enabled));
            object.insert("updated_at".to_owned(), Value::String(now.clone()));
        }
        let workflow_id = workflow
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(id_for_write.as_str())
            .to_owned();
        let title = workflow.get("title").map(js_string).unwrap_or_default();
        repo.save_workflows_snapshot(&workflows, &now)
            .map_err(storage_message)?;
        Ok((workflow_id, previous, title))
    })
    .await?;

    let undo_state = state.clone();
    let undo_id = workflow_id.clone();
    let undo_now = ctx.now_iso();
    ctx.register_undo(UndoRegistration::new(
        format!("Reverter estado do workflow {title}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_id = undo_id.clone();
            let undo_now = undo_now.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut workflows = load_workflows(repo)?;
                    let Some(index) = find_workflow_index(&workflows, &undo_id) else {
                        return Ok(());
                    };
                    if let Some(object) = workflows[index].as_object_mut() {
                        object.insert("schedule_enabled".to_owned(), Value::Bool(previous));
                    }
                    repo.save_workflows_snapshot(&workflows, &undo_now)
                        .map_err(storage_message)
                })
                .await
            })
        }),
    ));

    Ok(json!({
        "id": workflow_id,
        "schedule_enabled": enabled,
    }))
}

/// Passos sintéticos do `run_now`: um por nó do fluxo, com 12 ms cada.
fn build_steps(workflow: &Value) -> Vec<Value> {
    let nodes = workflow
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    nodes
        .iter()
        .map(|node| {
            let title_text = match node.get("title") {
                Some(Value::Null) => "null".to_owned(),
                Some(value) => js_string(value),
                None => "undefined".to_owned(),
            };
            let mut step = Map::new();
            if let Some(node_id) = node.get("id") {
                step.insert("node_id".to_owned(), node_id.clone());
            }
            if let Some(title) = node.get("title") {
                step.insert("title".to_owned(), title.clone());
            }
            step.insert("status".to_owned(), Value::String("success".to_owned()));
            step.insert(
                "output".to_owned(),
                Value::String(format!("Etapa {title_text} executada manualmente.")),
            );
            step.insert("duration_ms".to_owned(), json!(12));
            Value::Object(step)
        })
        .collect()
}

/// `studio.workflows.run_now`: registra uma execução manual sintética (sem IA).
async fn run_now(
    state: &WorkflowsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let id = input.get("id").map(js_string).unwrap_or_default();
    let run_id = ctx.ids.make_id("run", ctx.now_ms(), 3);
    let started_at = ctx.now_iso();
    let finished_at = ctx.now_iso();
    let snapshot_now = ctx.now_iso();

    let run = write_with(state, move |repo| {
        let mut workflows = load_workflows(repo)?;
        let index = find_workflow_index(&workflows, &id)
            .ok_or_else(|| "Workflow não encontrado.".to_owned())?;
        let workflow = workflows[index].clone();
        let steps = build_steps(&workflow);

        let mut run_map = Map::new();
        run_map.insert("id".to_owned(), Value::String(run_id.clone()));
        if let Some(workflow_id) = workflow.get("id") {
            run_map.insert("workflow_id".to_owned(), workflow_id.clone());
        }
        if let Some(title) = workflow.get("title") {
            run_map.insert("workflow_title".to_owned(), title.clone());
        }
        run_map.insert("status".to_owned(), Value::String("success".to_owned()));
        run_map.insert("steps".to_owned(), Value::Array(steps));
        run_map.insert(
            "summary".to_owned(),
            Value::String("Execução manual concluída pelo Control Plane.".to_owned()),
        );
        run_map.insert("started_at".to_owned(), Value::String(started_at.clone()));
        run_map.insert("finished_at".to_owned(), Value::String(finished_at.clone()));
        let run = Value::Object(run_map);

        if let Some(object) = workflows[index].as_object_mut() {
            object.insert("last_run_at".to_owned(), Value::String(finished_at.clone()));
            object.insert(
                "last_run_status".to_owned(),
                Value::String("success".to_owned()),
            );
        }
        let mut runs = load_runs(repo)?;
        runs.insert(0, run.clone());
        repo.save_state_snapshots(&workflows, &runs, &snapshot_now)
            .map_err(storage_message)?;
        Ok(run)
    })
    .await?;

    Ok(json!({ "run": run }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    use calmon_storage::WriterCoordinator;
    use serde_json::json;

    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, TestDb, T0_ISO};
    use crate::control_plane::types::ExecutionStatus;

    const PROMPT: &str = "Todo dia às 7:30 quero um resumo matinal com minhas prioridades";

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
            "workflows",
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

    fn gateway_with(db_path: &Path, writer: Option<Arc<DomainWriter>>) -> Arc<ToolGateway> {
        let mut gateway = new_gateway();
        register(
            &mut gateway,
            WorkflowsDomainState::new(db_path.to_path_buf(), writer),
        );
        Arc::new(gateway)
    }

    fn stored_workflows(db_path: &Path) -> Vec<Value> {
        WorkflowsRepository::read_only(db_path)
            .unwrap()
            .load_workflows()
            .unwrap()
    }

    fn stored_runs(db_path: &Path) -> Vec<Value> {
        WorkflowsRepository::read_only(db_path)
            .unwrap()
            .load_runs()
            .unwrap()
    }

    #[tokio::test]
    async fn create_list_e_undo() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));

        let empty = invoke_auto(&gateway, "studio.workflows.list", json!({})).await;
        assert!(empty.ok, "{:?}", empty.error);
        assert_eq!(
            empty.output.unwrap(),
            json!({ "workflows": [], "runs": [] })
        );

        let created = invoke_auto(
            &gateway,
            "studio.workflows.create",
            json!({ "prompt": PROMPT, "title": "Resumo Matinal" }),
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
        let workflow = &output["workflow"];
        let workflow_id = workflow["id"].as_str().unwrap().to_owned();
        assert!(workflow_id.starts_with("wf_"), "{workflow_id}");
        assert_eq!(workflow["title"], "Resumo Matinal");
        assert_eq!(workflow["description"], PROMPT);
        assert_eq!(workflow["schedule_enabled"], true);
        assert_eq!(workflow["schedule_cron"], "30 7 * * *");
        assert_eq!(workflow["last_run_at"], Value::Null);
        assert_eq!(workflow["last_run_status"], "idle");
        assert_eq!(workflow["created_at"], T0_ISO);
        assert_eq!(workflow["updated_at"], T0_ISO);
        assert!(workflow["nodes"].as_array().unwrap().len() >= 3);

        let second = invoke_auto(
            &gateway,
            "studio.workflows.create",
            json!({ "prompt": "Organize minhas tarefas" }),
        )
        .await;
        assert!(second.ok, "{:?}", second.error);
        let second_id = second.output.clone().unwrap()["workflow"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(second.output.clone().unwrap()["workflow"]["title"]
            .as_str()
            .unwrap()
            .contains("Organize minhas tarefas"));

        let stored = stored_workflows(f.db.path());
        assert_eq!(stored.len(), 2);
        assert_eq!(stored[0]["id"], second_id);
        assert_eq!(stored[1]["id"], workflow_id);

        let listed = invoke_auto(&gateway, "studio.workflows.list", json!({})).await;
        let listed = listed.output.unwrap();
        assert_eq!(listed["workflows"].as_array().unwrap().len(), 2);
        assert_eq!(listed["workflows"][0]["id"], second_id);
        assert_eq!(listed["runs"], json!([]));

        let undo = gateway
            .perform_undo(&created.undo_id.expect("undo do create"))
            .await;
        assert!(undo.ok, "{:?}", undo.error);
        let stored = stored_workflows(f.db.path());
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0]["id"], second_id);
    }

    #[tokio::test]
    async fn toggle_altera_status_e_desfaz() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.workflows.create",
            json!({ "prompt": PROMPT }),
        )
        .await;
        let workflow_id = created.output.unwrap()["workflow"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let toggled = invoke_auto(
            &gateway,
            "studio.workflows.toggle",
            json!({ "id": workflow_id, "enabled": false }),
        )
        .await;
        assert!(toggled.ok, "{:?}", toggled.error);
        assert_eq!(
            toggled.output.clone().unwrap(),
            json!({ "id": workflow_id, "schedule_enabled": false })
        );
        let stored = stored_workflows(f.db.path());
        assert_eq!(stored[0]["schedule_enabled"], false);
        assert_eq!(stored[0]["updated_at"], T0_ISO);

        let undo = gateway
            .perform_undo(&toggled.undo_id.expect("undo do toggle"))
            .await;
        assert!(undo.ok, "{:?}", undo.error);
        assert_eq!(stored_workflows(f.db.path())[0]["schedule_enabled"], true);

        let missing = invoke_auto(
            &gateway,
            "studio.workflows.toggle",
            json!({ "id": "wf_fantasma", "enabled": true }),
        )
        .await;
        assert!(!missing.ok);
        assert_eq!(missing.error.as_deref(), Some("Workflow não encontrado."));
    }

    #[tokio::test]
    async fn run_now_registra_execucao_sintetica_e_atualiza_fluxo() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.workflows.create",
            json!({ "prompt": PROMPT, "title": "Rotina" }),
        )
        .await;
        let workflow = created.output.unwrap()["workflow"].clone();
        let workflow_id = workflow["id"].as_str().unwrap().to_owned();
        let node_count = workflow["nodes"].as_array().unwrap().len();

        let ran = invoke_auto(
            &gateway,
            "studio.workflows.run_now",
            json!({ "id": workflow_id }),
        )
        .await;
        assert!(ran.ok, "{:?}", ran.error);
        let run = ran.output.unwrap()["run"].clone();
        let run_id = run["id"].as_str().unwrap().to_owned();
        assert!(run_id.starts_with("run_"), "{run_id}");
        assert_eq!(run["workflow_id"], workflow_id);
        assert_eq!(run["workflow_title"], "Rotina");
        assert_eq!(run["status"], "success");
        assert_eq!(
            run["summary"],
            "Execução manual concluída pelo Control Plane."
        );
        assert_eq!(run["started_at"], T0_ISO);
        assert_eq!(run["finished_at"], T0_ISO);
        let steps = run["steps"].as_array().unwrap();
        assert_eq!(steps.len(), node_count);
        for (index, node) in workflow["nodes"].as_array().unwrap().iter().enumerate() {
            assert_eq!(steps[index]["node_id"], node["id"]);
            assert_eq!(steps[index]["title"], node["title"]);
            assert_eq!(steps[index]["status"], "success");
            assert_eq!(
                steps[index]["output"],
                format!(
                    "Etapa {} executada manualmente.",
                    node["title"].as_str().unwrap()
                )
            );
            assert_eq!(steps[index]["duration_ms"], 12);
        }

        let stored = stored_workflows(f.db.path());
        assert_eq!(stored[0]["last_run_at"], T0_ISO);
        assert_eq!(stored[0]["last_run_status"], "success");
        // `run_now` do Node não altera `updated_at` do fluxo.
        assert_eq!(stored[0]["updated_at"], T0_ISO);
        let runs = stored_runs(f.db.path());
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0]["id"], run_id);

        let missing = invoke_auto(
            &gateway,
            "studio.workflows.run_now",
            json!({ "id": "wf_fantasma" }),
        )
        .await;
        assert!(!missing.ok);
        assert_eq!(missing.error.as_deref(), Some("Workflow não encontrado."));
    }

    #[tokio::test]
    async fn list_limita_runs_em_20_e_persistencia_corta_em_60() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));
        let created = invoke_auto(
            &gateway,
            "studio.workflows.create",
            json!({ "prompt": PROMPT }),
        )
        .await;
        let workflow_id = created.output.unwrap()["workflow"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        // Semeia 65 execuções antigas: a persistência deve cortar em 60 ao gravar.
        let repo = WorkflowsRepository::writable(f.db.path()).unwrap();
        let workflows = repo.load_workflows().unwrap();
        let seeded: Vec<Value> = (0..65)
            .map(|index| json!({ "id": format!("run_old_{index}") }))
            .collect();
        repo.save_state_snapshots(&workflows, &seeded, T0_ISO)
            .unwrap();
        assert_eq!(stored_runs(f.db.path()).len(), 60);

        let ran = invoke_auto(
            &gateway,
            "studio.workflows.run_now",
            json!({ "id": workflow_id }),
        )
        .await;
        assert!(ran.ok, "{:?}", ran.error);
        let run_id = ran.output.unwrap()["run"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let runs = stored_runs(f.db.path());
        assert_eq!(runs.len(), 60);
        assert_eq!(runs[0]["id"], run_id);

        let listed = invoke_auto(&gateway, "studio.workflows.list", json!({})).await;
        let listed_runs = listed.output.unwrap()["runs"].as_array().unwrap().clone();
        assert_eq!(listed_runs.len(), 20);
        assert_eq!(listed_runs[0]["id"], run_id);
    }

    #[tokio::test]
    async fn escritas_sem_writer_falham_com_mensagem_clara() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), None);
        for (capability, input) in [
            ("studio.workflows.create", json!({ "prompt": PROMPT })),
            (
                "studio.workflows.toggle",
                json!({ "id": "wf_x", "enabled": true }),
            ),
            ("studio.workflows.run_now", json!({ "id": "wf_x" })),
        ] {
            let result = invoke_auto(&gateway, capability, input).await;
            assert!(!result.ok, "{capability}");
            assert_eq!(result.error.as_deref(), Some(NO_WRITER_MESSAGE));
        }
    }
}
