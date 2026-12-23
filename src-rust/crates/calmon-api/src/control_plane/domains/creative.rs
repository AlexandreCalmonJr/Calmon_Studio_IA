//! Capacidades de Criativo (ADR-017).
//!
//! Porte de `server/control-plane/capabilities/creative.ts`:
//! `studio.creative.list`, `generate_image`, `generate_video`,
//! `generate_music`, `create_spreadsheet`, `refine` e `export`.
//!
//! O estado `controlPlaneState.creativeJobs`/`artifacts` do Node vira
//! [`CreativeState`], protegido por `Mutex` e compartilhado pelos handlers,
//! com os mesmos tetos (`MAX_JOBS = 200`, mais novo primeiro). Cada escrita
//! registra a operação inversa no ledger de undo do gateway, como
//! `ctx.registerUndo` no Node.

use std::sync::{Arc, Mutex, MutexGuard};

use calmon_storage::{js_string, json_number};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::control_plane::domains::text::{is_js_whitespace, slice_utf16};
use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};
use crate::control_plane::hash::format_f64_js;
use crate::control_plane::live_transport::base64_encode;

/// Teto de jobs e artefatos em memória (`MAX_JOBS` de `state.ts`).
pub const MAX_JOBS: usize = 200;

/// Lista de artefatos devolvida por `studio.creative.list`.
pub const LIST_ARTIFACTS_LIMIT: usize = 20;

/// Teto do recorte do prompt no título do artefato de exportação.
pub const EXPORT_TITLE_PROMPT_MAX: usize = 60;

/// Job criativo (`CreativeJob` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreativeJob {
    pub id: String,
    pub kind: String,
    pub prompt: String,
    pub status: String,
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    pub created_at: String,
    pub updated_at: String,
}

/// Artefato criativo (`ArtifactRecord` de `state.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactRecord {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub mime_type: String,
    pub size_bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub created_at: String,
}

/// Estado em memória do domínio criativo.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CreativeState {
    /// Jobs criativos, mais novo primeiro (`creativeJobs`).
    pub jobs: Vec<CreativeJob>,
    /// Artefatos gerados, mais novo primeiro (`artifacts`).
    pub artifacts: Vec<ArtifactRecord>,
}

impl CreativeState {
    /// Insere um job no início e aplica o teto de `MAX_JOBS`.
    pub fn push_job(&mut self, job: CreativeJob) -> CreativeJob {
        self.jobs.insert(0, job);
        self.jobs.truncate(MAX_JOBS);
        self.jobs
            .first()
            .cloned()
            .expect("job recém-inserido existe")
    }

    /// Insere um artefato no início e aplica o teto de `MAX_JOBS`.
    pub fn push_artifact(&mut self, artifact: ArtifactRecord) -> ArtifactRecord {
        self.artifacts.insert(0, artifact);
        self.artifacts.truncate(MAX_JOBS);
        self.artifacts
            .first()
            .cloned()
            .expect("artefato recém-inserido existe")
    }

    /// Remove um artefato pelo id (`artifacts.filter(...)` do undo do Node).
    pub fn remove_artifact(&mut self, artifact_id: &str) {
        self.artifacts.retain(|item| item.id != artifact_id);
    }
}

/// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `String(text).trim()` do JavaScript.
pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `String(input.prompt || '').trim()`.
fn prompt_of(input: &Value) -> String {
    let raw = match input.get("prompt") {
        Some(Value::String(text)) => text.as_str(),
        Some(Value::Null) | None => "",
        Some(other) => return js_trim(&js_string(other)).to_owned(),
    };
    js_trim(raw).to_owned()
}

/// Campo de string opcional com semântica do `||` (string vazia cai no default).
pub(crate) fn non_empty_string<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

/// `studio.creative.list`.
fn list(state: &Mutex<CreativeState>, input: &Value) -> Result<Value, String> {
    let state = lock(state);
    let kind = non_empty_string(input, "kind");
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .map(|value| value as usize)
        .unwrap_or(20);
    let jobs = state
        .jobs
        .iter()
        .filter(|job| kind.is_none_or(|kind| job.kind == kind))
        .take(limit)
        .cloned()
        .collect::<Vec<_>>();
    let artifacts = state
        .artifacts
        .iter()
        .take(LIST_ARTIFACTS_LIMIT)
        .cloned()
        .collect::<Vec<_>>();
    Ok(json!({ "jobs": jobs, "artifacts": artifacts }))
}

/// `createMediaJob` de `creative.ts`.
fn create_media_job(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
    kind: &'static str,
) -> Result<Value, String> {
    let prompt = prompt_of(input);
    if prompt.is_empty() {
        return Err("Informe o prompt da geração.".to_owned());
    }
    let aspect_ratio = non_empty_string(input, "aspect_ratio")
        .unwrap_or(if kind == "video" { "16:9" } else { "1:1" })
        .to_owned();
    let estimated_cost_usd = match kind {
        "video" => 0.18,
        "image" => 0.04,
        _ => 0.0,
    };
    let provider = if kind == "image"
        && std::env::var("OPENAI_API_KEY")
            .map(|value| !value.is_empty())
            .unwrap_or(false)
    {
        "openai:gpt-image-1"
    } else {
        "local:studio"
    };
    let id = ctx.ids.make_id("job", ctx.now_ms(), 3);
    let mut metadata = Map::new();
    metadata.insert("aspect_ratio".to_owned(), Value::String(aspect_ratio));
    metadata.insert(
        "estimated_cost_usd".to_owned(),
        json_number(estimated_cost_usd),
    );
    metadata.insert(
        "requested_by".to_owned(),
        Value::String(ctx.tool.actor.clone()),
    );
    let job = CreativeJob {
        id: id.clone(),
        kind: kind.to_owned(),
        prompt,
        status: "queued".to_owned(),
        provider: provider.to_owned(),
        result_url: None,
        artifact_id: None,
        metadata: Some(metadata),
        created_at: ctx.now_iso(),
        updated_at: ctx.now_iso(),
    };
    let job = lock(state).push_job(job);

    let undo_state = state.clone();
    let job_id = job.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Cancelar job {kind}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let job_id = job_id.clone();
            Box::pin(async move {
                lock(&undo_state).jobs.retain(|item| item.id != job_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "job_id": job.id,
        "kind": kind,
        "status": job.status,
        "provider": job.provider,
        "estimated_cost_usd": json_number(estimated_cost_usd),
    }))
}

/// Texto de uma célula da planilha (`cell === null ? '' : String(cell)`).
fn spreadsheet_cell(cell: &Value) -> String {
    match cell {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number
            .as_f64()
            .map(format_f64_js)
            .unwrap_or_else(|| number.to_string()),
        other => js_string(other),
    }
}

/// Escapa uma célula CSV como o Node: aspas quando contém `"`, `,` ou `\n`.
fn escape_csv_cell(text: &str) -> String {
    if text.contains('"') || text.contains(',') || text.contains('\n') {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_owned()
    }
}

/// `studio.creative.create_spreadsheet`.
fn create_spreadsheet(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let title = input
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let columns = input
        .get("columns")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| item.as_str().unwrap_or("").to_owned())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let rows = input
        .get("rows")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let row_count = rows.len();
    let header = columns.join(",");
    let body = rows
        .iter()
        .map(|row| {
            let cells = row
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .map(|cell| escape_csv_cell(&spreadsheet_cell(cell)))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            cells.join(",")
        })
        .collect::<Vec<_>>()
        .join("\n");
    let csv = format!("{header}\n{body}");
    let size_bytes = csv.len();
    let artifact = ArtifactRecord {
        id: ctx.ids.make_id("art", ctx.now_ms(), 3),
        kind: "spreadsheet".to_owned(),
        title: title.clone(),
        mime_type: "text/csv".to_owned(),
        size_bytes,
        url: Some(format!(
            "data:text/csv;base64,{}",
            base64_encode(csv.as_bytes())
        )),
        created_at: ctx.now_iso(),
    };
    let artifact = lock(state).push_artifact(artifact);

    let undo_state = state.clone();
    let artifact_id = artifact.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Excluir planilha {title}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let artifact_id = artifact_id.clone();
            Box::pin(async move {
                lock(&undo_state)
                    .artifacts
                    .retain(|item| item.id != artifact_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "artifact_id": artifact.id,
        "title": artifact.title,
        "size_bytes": size_bytes,
        "row_count": row_count,
    }))
}

/// `studio.creative.refine`.
fn refine(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let job_id = input
        .get("job_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let prompt = input
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let now = ctx.now_iso();
    let (previous_prompt, previous_status, job_prompt, job_status) = {
        let mut state = lock(state);
        let Some(job) = state.jobs.iter_mut().find(|item| item.id == job_id) else {
            return Err("Job não encontrado.".to_owned());
        };
        let previous_prompt = job.prompt.clone();
        let previous_status = job.status.clone();
        job.prompt = prompt;
        job.status = "queued".to_owned();
        job.updated_at = now;
        (
            previous_prompt,
            previous_status,
            job.prompt.clone(),
            job.status.clone(),
        )
    };

    let undo_state = state.clone();
    let undo_clock = ctx.clock.clone();
    let undo_job_id = job_id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Reverter refinamento de {job_id}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_clock = undo_clock.clone();
            let undo_job_id = undo_job_id.clone();
            let previous_prompt = previous_prompt.clone();
            let previous_status = previous_status.clone();
            Box::pin(async move {
                let mut state = lock(&undo_state);
                if let Some(job) = state.jobs.iter_mut().find(|item| item.id == undo_job_id) {
                    job.prompt = previous_prompt;
                    job.status = previous_status;
                    job.updated_at = undo_clock.now_iso();
                }
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "job_id": job_id,
        "prompt": job_prompt,
        "status": job_status,
    }))
}

/// `studio.creative.export`.
fn export(
    state: &Arc<Mutex<CreativeState>>,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let job_id = input
        .get("job_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let format = non_empty_string(input, "format").map(str::to_owned);
    let job = {
        let state = lock(state);
        state.jobs.iter().find(|item| item.id == job_id).cloned()
    };
    let Some(job) = job else {
        return Err("Job não encontrado.".to_owned());
    };
    let kind = match job.kind.as_str() {
        "spreadsheet" => "spreadsheet",
        "video" => "video",
        _ => "image",
    };
    let format_label = format.as_deref().unwrap_or("export");
    let title = format!(
        "{} ({format_label})",
        slice_utf16(&job.prompt, EXPORT_TITLE_PROMPT_MAX)
    );
    let mime_type = match format.as_deref() {
        Some("pdf") => "application/pdf",
        Some("csv") => "text/csv",
        _ => "application/octet-stream",
    };
    let artifact = ArtifactRecord {
        id: ctx.ids.make_id("art", ctx.now_ms(), 3),
        kind: kind.to_owned(),
        title,
        mime_type: mime_type.to_owned(),
        size_bytes: 0,
        url: None,
        created_at: ctx.now_iso(),
    };
    let artifact = lock(state).push_artifact(artifact);

    let undo_state = state.clone();
    let artifact_id = artifact.id.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Remover exportação {}", artifact.id),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let artifact_id = artifact_id.clone();
            Box::pin(async move {
                lock(&undo_state)
                    .artifacts
                    .retain(|item| item.id != artifact_id);
                Ok(())
            })
        }),
    ));

    Ok(json!({
        "artifact_id": artifact.id,
        "job_id": job.id,
        "format": format.unwrap_or_else(|| "original".to_owned()),
    }))
}

/// Registra os sete handlers do namespace `studio.creative` no gateway.
pub fn register(gateway: &mut ToolGateway) -> Arc<Mutex<CreativeState>> {
    let state = Arc::new(Mutex::new(CreativeState::default()));

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.list",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { list(&s, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.generate_image",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_media_job(&s, &ctx, &input, "image") })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.generate_video",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_media_job(&s, &ctx, &input, "video") })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.generate_music",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_media_job(&s, &ctx, &input, "music") })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.create_spreadsheet",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_spreadsheet(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.refine",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { refine(&s, &ctx, &input) })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.creative.export",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { export(&s, &ctx, &input) })
        }),
    );

    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::domains::test_utils::{invoke_auto, new_gateway, T0_ISO};
    use crate::control_plane::live_transport::base64_encode;
    use crate::control_plane::types::ExecutionStatus;

    fn gateway_with_creative() -> (Arc<ToolGateway>, Arc<Mutex<CreativeState>>) {
        let mut gateway = new_gateway();
        let state = register(&mut gateway);
        (Arc::new(gateway), state)
    }

    #[tokio::test]
    async fn gera_lista_refina_e_exporta_com_undo() {
        let (gateway, state) = gateway_with_creative();

        let image = invoke_auto(
            &gateway,
            "studio.creative.generate_image",
            json!({ "prompt": "gato laranja", "aspect_ratio": "4:3" }),
        )
        .await;
        assert_eq!(image.status, ExecutionStatus::Executed, "{:?}", image.error);
        let output = image.output.clone().unwrap();
        assert_eq!(output["kind"], "image");
        assert_eq!(output["status"], "queued");
        assert_eq!(output["estimated_cost_usd"], json!(0.04));
        let image_job = output["job_id"].as_str().unwrap().to_owned();
        assert!(image_job.starts_with("job_"));
        let image_undo = image.undo_id.clone().expect("generate_image tem undo");

        let video = invoke_auto(
            &gateway,
            "studio.creative.generate_video",
            json!({ "prompt": "onda azul" }),
        )
        .await;
        assert_eq!(video.status, ExecutionStatus::Executed);
        assert_eq!(
            video.output.as_ref().unwrap()["estimated_cost_usd"],
            json!(0.18)
        );
        let video_job = video.output.as_ref().unwrap()["job_id"]
            .as_str()
            .unwrap()
            .to_owned();

        let music = invoke_auto(
            &gateway,
            "studio.creative.generate_music",
            json!({ "prompt": "lofi suave" }),
        )
        .await;
        assert_eq!(music.status, ExecutionStatus::Executed);
        assert_eq!(
            music.output.as_ref().unwrap()["estimated_cost_usd"],
            json!(0)
        );

        // Estado interno na ordem do Node: job mais novo primeiro, defaults do
        // metadata e ator do contexto.
        {
            let state = lock(&state);
            assert_eq!(state.jobs.len(), 3);
            assert_eq!(state.jobs[0].kind, "music");
            assert_eq!(state.jobs[1].kind, "video");
            assert_eq!(
                state.jobs[1].metadata.as_ref().unwrap()["aspect_ratio"],
                json!("16:9")
            );
            assert_eq!(state.jobs[2].kind, "image");
            assert_eq!(
                state.jobs[2].metadata.as_ref().unwrap()["aspect_ratio"],
                json!("4:3")
            );
            assert_eq!(
                state.jobs[2].metadata.as_ref().unwrap()["requested_by"],
                json!("tester")
            );
            assert_eq!(state.jobs[0].created_at, T0_ISO);
        }

        let listed = invoke_auto(
            &gateway,
            "studio.creative.list",
            json!({ "kind": "video", "limit": 1 }),
        )
        .await;
        assert_eq!(listed.status, ExecutionStatus::Executed);
        let listed = listed.output.unwrap();
        assert_eq!(listed["jobs"].as_array().unwrap().len(), 1);
        assert_eq!(listed["jobs"][0]["id"], video_job);
        assert!(listed["artifacts"].as_array().unwrap().is_empty());

        let refined = invoke_auto(
            &gateway,
            "studio.creative.refine",
            json!({ "job_id": image_job, "prompt": "gato laranja dormindo" }),
        )
        .await;
        assert_eq!(refined.status, ExecutionStatus::Executed);
        assert_eq!(
            refined.output.as_ref().unwrap()["prompt"],
            "gato laranja dormindo"
        );
        assert_eq!(refined.output.as_ref().unwrap()["status"], "queued");
        let refine_undo = refined.undo_id.clone().expect("refine tem undo");
        let undo = gateway.perform_undo(&refine_undo).await;
        assert!(undo.ok, "{:?}", undo.error);
        {
            let state = lock(&state);
            let job = state.jobs.iter().find(|job| job.id == image_job).unwrap();
            assert_eq!(job.prompt, "gato laranja");
            assert_eq!(job.status, "queued");
            assert_eq!(job.updated_at, T0_ISO);
        }

        let exported = invoke_auto(
            &gateway,
            "studio.creative.export",
            json!({ "job_id": video_job, "format": "mp4" }),
        )
        .await;
        assert_eq!(
            exported.status,
            ExecutionStatus::Executed,
            "{:?}",
            exported.error
        );
        let export_output = exported.output.unwrap();
        assert_eq!(export_output["job_id"], video_job);
        assert_eq!(export_output["format"], "mp4");
        assert_eq!(lock(&state).artifacts.len(), 1);
        assert_eq!(lock(&state).artifacts[0].kind, "video");
        assert_eq!(lock(&state).artifacts[0].title, "onda azul (mp4)");
        assert_eq!(lock(&state).artifacts[0].size_bytes, 0);
        assert!(lock(&state).artifacts[0].url.is_none());

        let undo = gateway
            .perform_undo(exported.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert!(lock(&state).artifacts.is_empty());

        let without_format = invoke_auto(
            &gateway,
            "studio.creative.export",
            json!({ "job_id": image_job }),
        )
        .await;
        assert_eq!(without_format.status, ExecutionStatus::Executed);
        assert_eq!(
            without_format.output.as_ref().unwrap()["format"],
            "original"
        );
        assert_eq!(lock(&state).artifacts[0].title, "gato laranja (export)");
        assert_eq!(lock(&state).artifacts[0].kind, "image");

        // Undo de generate_image remove o job de volta.
        let undo = gateway.perform_undo(&image_undo).await;
        assert!(undo.ok);
        assert!(lock(&state).jobs.iter().all(|job| job.id != image_job));
    }

    #[tokio::test]
    async fn planilha_escreve_csv_escapado_e_desfaz() {
        let (gateway, state) = gateway_with_creative();
        let result = invoke_auto(
            &gateway,
            "studio.creative.create_spreadsheet",
            json!({
                "title": "Vendas",
                "columns": ["nome", "nota"],
                "rows": [
                    ["Ana, Silva", "10"],
                    ["Diz \"oi\"", null],
                    ["Linha\nNova", true],
                    [1.5, false],
                ],
            }),
        )
        .await;
        assert_eq!(
            result.status,
            ExecutionStatus::Executed,
            "{:?}",
            result.error
        );
        let output = result.output.clone().unwrap();
        assert_eq!(output["title"], "Vendas");
        assert_eq!(output["row_count"], 4);

        let expected_csv =
            "nome,nota\n\"Ana, Silva\",10\n\"Diz \"\"oi\"\"\",\n\"Linha\nNova\",true\n1.5,false";
        assert_eq!(output["size_bytes"], json!(expected_csv.len()));
        let artifact = lock(&state).artifacts[0].clone();
        assert_eq!(artifact.kind, "spreadsheet");
        assert_eq!(artifact.mime_type, "text/csv");
        assert_eq!(artifact.size_bytes, expected_csv.len());
        assert_eq!(
            artifact.url.as_deref(),
            Some(
                format!(
                    "data:text/csv;base64,{}",
                    base64_encode(expected_csv.as_bytes())
                )
                .as_str()
            )
        );

        let undo = gateway
            .perform_undo(result.undo_id.as_deref().unwrap())
            .await;
        assert!(undo.ok);
        assert!(lock(&state).artifacts.is_empty());
    }

    #[tokio::test]
    async fn erros_de_validacao_e_tetos_do_buffer() {
        let (gateway, state) = gateway_with_creative();

        let blank = invoke_auto(
            &gateway,
            "studio.creative.generate_image",
            json!({ "prompt": "  " }),
        )
        .await;
        assert_eq!(blank.status, ExecutionStatus::Failed);
        assert_eq!(blank.error.as_deref(), Some("Informe o prompt da geração."));
        assert!(lock(&state).jobs.is_empty());

        let missing = invoke_auto(
            &gateway,
            "studio.creative.refine",
            json!({ "job_id": "job_inexistente", "prompt": "novo" }),
        )
        .await;
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(missing.error.as_deref(), Some("Job não encontrado."));

        let missing_export = invoke_auto(
            &gateway,
            "studio.creative.export",
            json!({ "job_id": "job_inexistente" }),
        )
        .await;
        assert_eq!(missing_export.status, ExecutionStatus::Failed);
        assert_eq!(missing_export.error.as_deref(), Some("Job não encontrado."));

        // Teto de 200 jobs, mais novo primeiro.
        {
            let mut state = lock(&state);
            for index in 0..205 {
                state.push_job(CreativeJob {
                    id: format!("job_{index}"),
                    kind: "image".to_owned(),
                    prompt: format!("p{index}"),
                    status: "queued".to_owned(),
                    provider: "local:studio".to_owned(),
                    result_url: None,
                    artifact_id: None,
                    metadata: None,
                    created_at: T0_ISO.to_owned(),
                    updated_at: T0_ISO.to_owned(),
                });
            }
            assert_eq!(state.jobs.len(), MAX_JOBS);
            assert_eq!(state.jobs[0].id, "job_204");
            assert_eq!(state.jobs[199].id, "job_5");
        }
    }
}
