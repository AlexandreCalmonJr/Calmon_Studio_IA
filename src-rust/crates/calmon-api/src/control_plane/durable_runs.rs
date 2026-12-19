//! Motor de execuções duráveis do chat (`server/agents/durableRunEngine.ts`).
//!
//! Orquestra checkpoints, replay e retomada sobre o repositório
//! [`DurableRunsRepository`] (`calmon-storage`): iniciar run, registrar passo,
//! salvar artefato no storage confinado, completar/falhar e preparar/concluir a
//! retomada a partir de um checkpoint. A persistência é sempre injetada (o
//! repositório já aberto) e o relógio/ids vêm do SQLite do Node
//! (`now_iso`/`generated_id` do repositório), sem estado global.
//!
//! # Divisão da retomada
//!
//! No Node, `resumeRunFromCheckpoint` recebe um callback assíncrono de
//! continuação. Em Rust a inferência vive na rota, então a mesma sequência é
//! dividida em duas fases determinísticas:
//!
//! 1. [`prepare_resume`]: lê o detalhe, calcula o alvo, grava o passo `plan` e
//!    devolve o snapshot necessário à continuação;
//! 2. [`finish_resume`] (ou [`finish_resume_without_continuation`]): grava os
//!    passos restantes, o artefato opcional e o update final com o resultado da
//!    continuação.
//!
//! A ordem das escritas e o conteúdo de cada campo seguem o arquivo Node.

use calmon_storage::{
    js_slice, AgentRun, AgentRunStep, AppendRunStepInput, CreateAgentRunInput,
    DurableRunsRepository, RecordRunArtifactInput, RunArtifact, StorageError, UpdateAgentRunPatch,
    UpdateRunStepPatch,
};
use serde::Serialize;
use serde_json::{json, Map, Value};

use super::artifact_storage::LocalConfinedStorage;

/// Detalhe de uma execução (`AgentRunDetail`): run, passos e artefatos.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RunDetail {
    /// Execução.
    pub run: AgentRun,
    /// Passos granulares, na ordem do repositório.
    pub steps: Vec<AgentRunStep>,
    /// Artefatos do dono, mais recentes primeiro.
    pub artifacts: Vec<RunArtifact>,
}

/// Entrada de [`start_run`].
#[derive(Debug, Clone)]
pub struct StartRunInput {
    /// Id opcional (default gerado pelo repositório).
    pub id: Option<String>,
    /// Sessão de chat.
    pub session_id: String,
    /// Dono.
    pub user_id: String,
    /// Papel do agente.
    pub agent_role: String,
    /// Nome do agente.
    pub agent_name: String,
    /// Pedido original.
    pub prompt: String,
    /// Modelo usado (default vazio).
    pub model_used: Option<String>,
    /// Modo de execução (default `hybrid`).
    pub execution_mode: Option<String>,
    /// Checkpoint inicial (default `{stage:'started'}`).
    pub checkpoint: Option<Value>,
}

/// Entrada de [`record_step`].
#[derive(Debug, Clone)]
pub struct RecordStepInput {
    /// Run dono do passo.
    pub run_id: String,
    /// Índice do passo.
    pub step_index: i64,
    /// Tipo (`plan`, `memory`, `model`, `tool`, `sandbox`, `mcp`, `artifact`, `response`...).
    pub kind: String,
    /// Título exibido.
    pub title: String,
    /// Status (default `completed`).
    pub status: Option<String>,
    /// Duração (default 0).
    pub duration_ms: Option<i64>,
    /// Resumo de entrada (default vazio).
    pub input_summary: Option<String>,
    /// Resumo de saída (default vazio).
    pub output_summary: Option<String>,
    /// Payload do checkpoint (default `{}`).
    pub checkpoint_payload: Option<Value>,
}

/// Entrada de [`save_artifact`].
#[derive(Debug, Clone)]
pub struct SaveArtifactInput {
    /// Run dono.
    pub run_id: String,
    /// Sessão.
    pub session_id: String,
    /// Dono.
    pub user_id: String,
    /// Título exibido.
    pub title: String,
    /// Tipo do artefato.
    pub kind: String,
    /// Nome do arquivo na chave de storage.
    pub filename: String,
    /// Conteúdo.
    pub content: Vec<u8>,
    /// MIME.
    pub mime_type: String,
}

/// Entrada de [`complete_run`].
#[derive(Debug, Clone)]
pub struct CompleteRunInput {
    /// Run.
    pub run_id: String,
    /// Modelo usado.
    pub model_used: Option<String>,
    /// Modo de execução.
    pub execution_mode: Option<String>,
    /// Resumo final.
    pub final_summary: String,
    /// Checkpoint final.
    pub checkpoint: Option<Value>,
}

/// Resultado de uma continuação de retomada.
#[derive(Debug, Clone)]
pub struct ContinuationResult {
    /// Texto produzido.
    pub output: String,
    /// Modelo usado.
    pub model_used: Option<String>,
    /// Modo de execução.
    pub execution_mode: Option<String>,
    /// Erro fatal da continuação (o serviço do chat captura erros do provedor
    /// antes e devolve fallback local, como no Node).
    pub error: Option<String>,
    /// Duração medida pela rota (`Math.max(1, Date.now() - startedMs)`).
    pub duration_ms: i64,
    /// Artefato opcional a salvar.
    pub artifact: Option<ContinuationArtifact>,
}

/// Artefato produzido pela continuação (sem run/sessão/dono, preenchidos no finish).
#[derive(Debug, Clone)]
pub struct ContinuationArtifact {
    /// Título.
    pub title: String,
    /// Nome do arquivo.
    pub filename: String,
    /// Tipo.
    pub kind: String,
    /// Conteúdo.
    pub content: Vec<u8>,
    /// MIME.
    pub mime_type: String,
}

/// Snapshot devolvido por [`prepare_resume`] e consumido por [`finish_resume`].
#[derive(Debug, Clone)]
pub struct ResumePreparation {
    /// Run como estava antes do plano (o Node passa `existing.run` à continuação).
    pub run: AgentRun,
    /// Passos antes do plano.
    pub steps: Vec<AgentRunStep>,
    /// Artefatos antes do plano.
    pub artifacts: Vec<RunArtifact>,
    /// Índice alvo do checkpoint.
    pub resume_target: usize,
    /// Passos até o alvo (inclusive).
    pub prior_steps: Vec<AgentRunStep>,
    /// Índice do próximo passo.
    pub next_step_index: i64,
    /// Passo de plano gravado.
    pub plan_step: AgentRunStep,
}

/// `startRun` do `DurableRunEngine`.
pub fn start_run(
    repo: &DurableRunsRepository,
    input: StartRunInput,
) -> Result<AgentRun, StorageError> {
    repo.create_agent_run(CreateAgentRunInput {
        id: input.id,
        session_id: input.session_id,
        user_id: input.user_id,
        agent_role: input.agent_role,
        agent_name: input.agent_name,
        prompt: input.prompt,
        status: Some("running".to_owned()),
        model_used: Some(input.model_used.unwrap_or_default()),
        execution_mode: Some(
            input
                .execution_mode
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "hybrid".to_owned()),
        ),
        checkpoint: Some(
            input
                .checkpoint
                .unwrap_or_else(|| json!({ "stage": "started" })),
        ),
        ..CreateAgentRunInput::default()
    })
}

/// `recordStep` do `DurableRunEngine`.
pub fn record_step(
    repo: &DurableRunsRepository,
    input: RecordStepInput,
) -> Result<AgentRunStep, StorageError> {
    repo.append_agent_run_step(AppendRunStepInput {
        id: None,
        run_id: input.run_id,
        step_index: input.step_index,
        kind: input.kind,
        title: input.title,
        status: Some(
            input
                .status
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "completed".to_owned()),
        ),
        duration_ms: Some(input.duration_ms.unwrap_or(0)),
        input_summary: Some(input.input_summary.unwrap_or_default()),
        output_summary: Some(input.output_summary.unwrap_or_default()),
        checkpoint_payload: Some(input.checkpoint_payload.unwrap_or_else(|| json!({}))),
        finished_at: None,
    })
}

/// `saveArtifact`: grava no storage confinado e registra em `run_artifacts`.
pub fn save_artifact(
    repo: &DurableRunsRepository,
    storage: &LocalConfinedStorage,
    input: SaveArtifactInput,
) -> Result<RunArtifact, StorageError> {
    let receipt = storage.put_object(
        &input.user_id,
        &input.run_id,
        &input.filename,
        &input.content,
        &input.mime_type,
    )?;
    let preview: String = input.content_preview();
    repo.record_run_artifact(RecordRunArtifactInput {
        id: None,
        run_id: input.run_id,
        session_id: input.session_id,
        user_id: input.user_id,
        title: input.title,
        kind: input.kind,
        mime_type: receipt.mime_type,
        storage_driver: receipt.driver,
        storage_key: receipt.storage_key,
        size_bytes: receipt.size_bytes as i64,
        sha256: receipt.sha256,
        preview_text: Some(preview),
    })
}

impl SaveArtifactInput {
    /// `content.slice(0, 12000)` sobre o texto UTF-8 do conteúdo.
    fn content_preview(&self) -> String {
        let text = String::from_utf8_lossy(&self.content);
        js_slice(&text, 12_000)
    }
}

/// `completeRun` do `DurableRunEngine`.
pub fn complete_run(
    repo: &DurableRunsRepository,
    input: CompleteRunInput,
) -> Result<Option<AgentRun>, StorageError> {
    let finished_at = repo.now_iso()?;
    repo.update_agent_run(
        &input.run_id,
        UpdateAgentRunPatch {
            status: Some("completed".to_owned()),
            model_used: input.model_used,
            execution_mode: input.execution_mode,
            final_summary: Some(input.final_summary),
            checkpoint: input.checkpoint,
            finished_at: Some(finished_at),
            ..UpdateAgentRunPatch::default()
        },
    )
}

/// `failRun` do `DurableRunEngine`.
pub fn fail_run(
    repo: &DurableRunsRepository,
    run_id: &str,
    error_message: &str,
) -> Result<Option<AgentRun>, StorageError> {
    let finished_at = repo.now_iso()?;
    repo.update_agent_run(
        run_id,
        UpdateAgentRunPatch {
            status: Some("failed".to_owned()),
            error_message: Some(Some(error_message.to_owned())),
            finished_at: Some(finished_at),
            ..UpdateAgentRunPatch::default()
        },
    )
}

/// `listRuns` do `DurableRunEngine`.
pub fn list_runs(
    repo: &DurableRunsRepository,
    user_id: &str,
    session_id: Option<&str>,
    limit: i64,
) -> Result<Vec<AgentRun>, StorageError> {
    repo.list_agent_runs(Some(user_id), session_id, Some(limit))
}

/// `getRunDetail`: `None` quando o run não existe ou é de outro dono.
pub fn get_run_detail(
    repo: &DurableRunsRepository,
    run_id: &str,
    user_id: &str,
) -> Result<Option<RunDetail>, StorageError> {
    let Some(run) = repo.get_agent_run(run_id, Some(user_id))? else {
        return Ok(None);
    };
    let steps = repo.list_agent_run_steps(&run.id)?;
    let artifacts = repo.list_run_artifacts(&run.id, Some(user_id))?;
    Ok(Some(RunDetail {
        run,
        steps,
        artifacts,
    }))
}

/// Alvo da retomada como no Node (`from_step_index` clampado).
pub fn resume_target(from_step_index: Option<i64>, steps_len: usize) -> usize {
    let last = steps_len.saturating_sub(1);
    match from_step_index {
        Some(index) => index.clamp(0, last.max(0) as i64) as usize,
        None => last,
    }
}

/// Título do passo de plano: `Retomado do checkpoint #N (título)`.
pub fn plan_step_title(resume_target: usize, target_step: Option<&AgentRunStep>) -> String {
    match target_step {
        Some(step) => format!(
            "Retomado do checkpoint #{} ({})",
            resume_target + 1,
            step.title
        ),
        None => format!("Retomado do checkpoint #{}", resume_target + 1),
    }
}

/// Contexto dos passos anteriores no prompt de continuação.
pub fn prior_steps_context(prior_steps: &[AgentRunStep]) -> String {
    prior_steps
        .iter()
        .map(|step| {
            let summary = if !step.output_summary.is_empty() {
                &step.output_summary
            } else if !step.input_summary.is_empty() {
                &step.input_summary
            } else {
                &step.status
            };
            format!(
                "#{} [{}] {}: {}",
                step.step_index + 1,
                step.kind,
                step.title,
                summary
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Prompt de continuação montado pelo `chatArtifactService.ts`.
pub fn continuation_prompt(
    run: &AgentRun,
    resume_from_step: usize,
    prior_steps: &[AgentRunStep],
) -> String {
    let prior_context = prior_steps_context(prior_steps);
    let parts = [
        format!(
            "Retomada de execução durável a partir do checkpoint #{}.",
            resume_from_step + 1
        ),
        format!("Solicitação original: {}", run.prompt),
        if prior_context.is_empty() {
            String::new()
        } else {
            format!("Passos já concluídos:\n{prior_context}")
        },
        "Continue e conclua a entrega de forma clara e objetiva em português.".to_owned(),
    ];
    parts
        .iter()
        .filter(|part| !part.is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Instrução de sistema da continuação.
pub fn continuation_system_instruction(run: &AgentRun) -> String {
    format!(
        "Você é {} (@{}) retomando uma execução interrompida a partir de um checkpoint persistido no banco do Calmon Studio.",
        run.agent_name, run.agent_role
    )
}

/// Saída da continuação quando nenhum provedor está configurado.
pub fn local_replay_output(run: &AgentRun, resume_from_step: usize, prior_count: usize) -> String {
    format!(
        "Checkpoint #{} restaurado para \"{}\". Contexto íntegro ({} passo(s) preservados); configure GEMINI_API_KEY, Ollama ou um provedor externo para re-executar a inferência IA.",
        resume_from_step + 1,
        js_slice(&run.prompt, 100),
        prior_count
    )
}

/// Saída da continuação quando o provedor configurado falhou.
pub fn local_fallback_output(resume_from_step: usize, prior_count: usize, message: &str) -> String {
    format!(
        "Checkpoint #{} restaurado ({} passo(s) preservados). A chamada ao provedor de IA não pôde ser concluída agora ({}).",
        resume_from_step + 1,
        prior_count,
        message
    )
}

/// Primeira fase de `resumeRunFromCheckpoint`: grava o passo de plano.
///
/// Devolve `None` quando o run não existe para o dono (404 da rota).
pub fn prepare_resume(
    repo: &DurableRunsRepository,
    run_id: &str,
    user_id: &str,
    from_step_index: Option<i64>,
    with_continuation: bool,
) -> Result<Option<ResumePreparation>, StorageError> {
    let Some(existing) = get_run_detail(repo, run_id, user_id)? else {
        return Ok(None);
    };

    let next_index = existing.steps.len() as i64;
    let resume_target = resume_target(from_step_index, existing.steps.len());
    let target_step = existing.steps.get(resume_target).cloned();
    let prior_steps: Vec<AgentRunStep> = existing
        .steps
        .iter()
        .take(resume_target + 1)
        .cloned()
        .collect();

    let plan_step = record_step(
        repo,
        RecordStepInput {
            run_id: existing.run.id.clone(),
            step_index: next_index,
            kind: "plan".to_owned(),
            title: plan_step_title(resume_target, target_step.as_ref()),
            status: Some("completed".to_owned()),
            duration_ms: Some(5),
            input_summary: Some(format!("Status anterior: {}", existing.run.status)),
            output_summary: Some(if with_continuation {
                "Snapshot restaurado do banco; iniciando re-execução real a partir deste checkpoint."
                    .to_owned()
            } else {
                "Contexto restaurado a partir do snapshot persistido em banco; pronto para continuidade."
                    .to_owned()
            }),
            checkpoint_payload: Some(json!({
                "resumed_from_step": resume_target,
                "previous_status": existing.run.status,
                "resumed_at": repo.now_iso()?,
            })),
        },
    )?;

    Ok(Some(ResumePreparation {
        run: existing.run,
        steps: existing.steps,
        artifacts: existing.artifacts,
        resume_target,
        prior_steps,
        next_step_index: next_index + 1,
        plan_step,
    }))
}

/// Ramo sem continuação: completa o run com o checkpoint do plano.
pub fn finish_resume_without_continuation(
    repo: &DurableRunsRepository,
    preparation: ResumePreparation,
) -> Result<RunDetail, StorageError> {
    let target_step = preparation.steps.get(preparation.resume_target);
    let final_summary = if !preparation.run.final_summary.is_empty() {
        preparation.run.final_summary.clone()
    } else {
        format!(
            "Execução retomada a partir do checkpoint #{} ({}).",
            preparation.resume_target + 1,
            target_step
                .map(|step| step.title.as_str())
                .unwrap_or("início")
        )
    };
    repo.update_agent_run(
        &preparation.run.id,
        UpdateAgentRunPatch {
            status: Some("completed".to_owned()),
            error_message: Some(None),
            final_summary: Some(final_summary),
            checkpoint: Some(json!({
                "resumed_from_step": preparation.resume_target,
                "last_step_id": preparation.plan_step.id,
                "resumed_at": repo.now_iso()?,
            })),
            finished_at: Some(repo.now_iso()?),
            ..UpdateAgentRunPatch::default()
        },
    )?;
    get_run_detail(repo, &preparation.run.id, &preparation.run.user_id)?
        .ok_or_else(missing_run_error)
}

/// Erro de invariante: o run existia antes do update e sumiu depois.
fn missing_run_error() -> StorageError {
    StorageError::Io {
        path: std::path::PathBuf::from("agent_runs"),
        source: std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "execução desapareceu após a escrita",
        ),
    }
}

/// Segunda fase de `resumeRunFromCheckpoint` com o resultado da continuação.
pub fn finish_resume(
    repo: &DurableRunsRepository,
    storage: &LocalConfinedStorage,
    preparation: ResumePreparation,
    result: ContinuationResult,
) -> Result<RunDetail, StorageError> {
    let existing = &preparation.run;
    let mut next_index = preparation.next_step_index;

    if let Some(error) = result.error {
        record_step(
            repo,
            RecordStepInput {
                run_id: existing.id.clone(),
                step_index: next_index,
                kind: "model".to_owned(),
                title: "Continuação interrompida (provedor indisponível)".to_owned(),
                status: Some("failed".to_owned()),
                duration_ms: Some(result.duration_ms),
                input_summary: Some(format!(
                    "Retomada a partir do passo #{}",
                    preparation.resume_target + 1
                )),
                output_summary: Some(js_slice(&error, 320)),
                checkpoint_payload: None,
            },
        )?;
        fail_run(repo, &existing.id, &js_slice(&error, 500))?;
        return get_run_detail(repo, &existing.id, &existing.user_id)?
            .ok_or_else(missing_run_error);
    }

    let model_used = result
        .model_used
        .clone()
        .unwrap_or_else(|| existing.model_used.clone());
    let model_step = record_step(
        repo,
        RecordStepInput {
            run_id: existing.id.clone(),
            step_index: next_index,
            kind: "model".to_owned(),
            title: format!(
                "Continuação executada ({})",
                if model_used.is_empty() {
                    "auto"
                } else {
                    &model_used
                }
            ),
            status: Some("completed".to_owned()),
            duration_ms: Some(result.duration_ms),
            input_summary: Some(format!(
                "Contexto de {} passo(s) restaurado(s)",
                preparation.prior_steps.len()
            )),
            output_summary: Some(js_slice(&result.output, 360)),
            checkpoint_payload: Some(json!({
                "resumed_from_step": preparation.resume_target,
                "model_used": model_used,
            })),
        },
    )?;
    next_index += 1;

    if let Some(artifact) = result.artifact {
        save_artifact(
            repo,
            storage,
            SaveArtifactInput {
                run_id: existing.id.clone(),
                session_id: existing.session_id.clone(),
                user_id: existing.user_id.clone(),
                title: artifact.title,
                kind: artifact.kind,
                filename: artifact.filename,
                content: artifact.content,
                mime_type: artifact.mime_type,
            },
        )?;
    }

    let response_step = record_step(
        repo,
        RecordStepInput {
            run_id: existing.id.clone(),
            step_index: next_index,
            kind: "response".to_owned(),
            title: "Entrega da retomada persistida".to_owned(),
            status: Some("completed".to_owned()),
            duration_ms: Some(2),
            input_summary: None,
            output_summary: Some(js_slice(&result.output, 320)),
            checkpoint_payload: None,
        },
    )?;

    repo.update_agent_run(
        &existing.id,
        UpdateAgentRunPatch {
            status: Some("completed".to_owned()),
            model_used: Some(model_used),
            execution_mode: result.execution_mode,
            error_message: Some(None),
            final_summary: Some(js_slice(&result.output, 2000)),
            checkpoint: Some(json!({
                "resumed_from_step": preparation.resume_target,
                "model_step_id": model_step.id,
                "last_step_id": response_step.id,
                "resumed_at": repo.now_iso()?,
            })),
            finished_at: Some(repo.now_iso()?),
            ..UpdateAgentRunPatch::default()
        },
    )?;
    get_run_detail(repo, &existing.id, &existing.user_id)?.ok_or_else(missing_run_error)
}

/// Atualiza um passo existente (usado pela rota de retomada em testes e pelo
/// fluxo de falha do stream).
pub fn update_step(
    repo: &DurableRunsRepository,
    step_id: &str,
    patch: UpdateRunStepPatch,
) -> Result<(), StorageError> {
    repo.update_agent_run_step(step_id, patch)
}

/// Serializa um checkpoint opcional como o `JSON.stringify` do Node.
pub fn checkpoint_object(checkpoint: Option<Value>) -> Value {
    checkpoint.unwrap_or_else(|| Value::Object(Map::new()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SCHEMA: &str = "
        CREATE TABLE agent_runs (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'admin',
          agent_role TEXT NOT NULL DEFAULT 'calmon_master',
          agent_name TEXT NOT NULL DEFAULT 'calmon',
          prompt TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued',
          model_used TEXT NOT NULL DEFAULT '',
          execution_mode TEXT NOT NULL DEFAULT 'hybrid',
          current_step_index INTEGER NOT NULL DEFAULT 0,
          total_steps INTEGER NOT NULL DEFAULT 0,
          final_summary TEXT NOT NULL DEFAULT '',
          checkpoint_json TEXT NOT NULL DEFAULT '{}',
          error_message TEXT,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE agent_run_steps (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          step_index INTEGER NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          input_summary TEXT NOT NULL DEFAULT '',
          output_summary TEXT NOT NULL DEFAULT '',
          checkpoint_payload_json TEXT NOT NULL DEFAULT '{}',
          started_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE run_artifacts (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'admin',
          title TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'markdown',
          mime_type TEXT NOT NULL DEFAULT 'text/plain',
          storage_driver TEXT NOT NULL DEFAULT 'local',
          storage_key TEXT NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL DEFAULT '',
          preview_text TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE TABLE sandbox_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'admin',
          run_id TEXT,
          driver TEXT NOT NULL DEFAULT 'local_confined',
          command TEXT NOT NULL,
          cwd TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'completed',
          exit_code INTEGER,
          stdout_excerpt TEXT NOT NULL DEFAULT '',
          stderr_excerpt TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
    ";

    fn repo() -> (DurableRunsRepository, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).expect("arquivo");
        let repo = DurableRunsRepository::writable(&path).expect("abrir");
        repo.connection().execute_batch(SCHEMA).expect("schema");
        (repo, dir)
    }

    fn start_input() -> StartRunInput {
        StartRunInput {
            id: None,
            session_id: "sess_1".to_owned(),
            user_id: "ana".to_owned(),
            agent_role: "maestro".to_owned(),
            agent_name: "Maestro".to_owned(),
            prompt: "faça o relatório".to_owned(),
            model_used: None,
            execution_mode: None,
            checkpoint: None,
        }
    }

    fn seed_run(repo: &DurableRunsRepository) -> AgentRun {
        let run = start_run(repo, start_input()).expect("run");
        for index in 0..2 {
            record_step(
                repo,
                RecordStepInput {
                    run_id: run.id.clone(),
                    step_index: index,
                    kind: "plan".to_owned(),
                    title: format!("Passo {index}"),
                    status: None,
                    duration_ms: None,
                    input_summary: Some("entrada".to_owned()),
                    output_summary: Some("saída".to_owned()),
                    checkpoint_payload: None,
                },
            )
            .expect("passo");
        }
        run
    }

    #[test]
    fn ciclo_completo_de_run() {
        let (repo, _dir) = repo();
        let run = start_run(&repo, start_input()).expect("run");
        assert!(run.id.starts_with("run_"));
        assert_eq!(run.status, "running");
        assert_eq!(run.execution_mode, "hybrid");
        assert_eq!(run.checkpoint_json, "{\"stage\":\"started\"}");

        let step = record_step(
            &repo,
            RecordStepInput {
                run_id: run.id.clone(),
                step_index: 0,
                kind: "memory".to_owned(),
                title: "Memória".to_owned(),
                status: None,
                duration_ms: None,
                input_summary: None,
                output_summary: None,
                checkpoint_payload: None,
            },
        )
        .expect("passo");
        assert_eq!(step.status, "completed");
        assert_eq!(step.checkpoint_payload_json, "{}");

        let completed = complete_run(
            &repo,
            CompleteRunInput {
                run_id: run.id.clone(),
                model_used: Some("gpt".to_owned()),
                execution_mode: Some("CLOUD".to_owned()),
                final_summary: "pronto".to_owned(),
                checkpoint: Some(json!({ "stage": "completed" })),
            },
        )
        .expect("completar")
        .expect("existe");
        assert_eq!(completed.status, "completed");
        assert_eq!(completed.model_used, "gpt");
        assert_eq!(completed.execution_mode, "CLOUD");
        assert_eq!(completed.final_summary, "pronto");
        assert!(completed.finished_at.is_some());

        let failed = fail_run(&repo, &run.id, "erro")
            .expect("falhar")
            .expect("existe");
        assert_eq!(failed.status, "failed");
        assert_eq!(failed.error_message.as_deref(), Some("erro"));

        let listed = list_runs(&repo, "ana", None, 25).expect("listar");
        assert_eq!(listed.len(), 1);
        let detail = get_run_detail(&repo, &run.id, "ana")
            .expect("detalhe")
            .expect("existe");
        assert_eq!(detail.steps.len(), 1);
        assert!(detail.artifacts.is_empty());
        assert!(get_run_detail(&repo, &run.id, "bia")
            .expect("detalhe")
            .is_none());
    }

    #[test]
    fn retomada_sem_continuacao() {
        let (repo, _dir) = repo();
        let run = seed_run(&repo);
        let preparation = prepare_resume(&repo, &run.id, "ana", None, false)
            .expect("preparar")
            .expect("existe");
        assert_eq!(preparation.resume_target, 1);
        assert_eq!(preparation.prior_steps.len(), 2);
        assert_eq!(
            preparation.plan_step.title,
            "Retomado do checkpoint #2 (Passo 1)"
        );
        assert_eq!(preparation.next_step_index, 3);

        let detail = finish_resume_without_continuation(&repo, preparation).expect("finalizar");
        assert_eq!(detail.run.status, "completed");
        assert_eq!(
            detail.run.final_summary,
            "Execução retomada a partir do checkpoint #2 (Passo 1)."
        );
        assert!(detail.run.checkpoint_json.contains("last_step_id"));
        assert!(detail.run.finished_at.is_some());
        assert_eq!(detail.steps.len(), 3);
    }

    #[test]
    fn retomada_com_continuacao_grava_passos_e_artefato() {
        let (repo, _dir) = repo();
        let run = seed_run(&repo);
        let storage = LocalConfinedStorage::new(_dir.path().join("artifacts")).expect("storage");
        let preparation = prepare_resume(&repo, &run.id, "ana", Some(0), true)
            .expect("preparar")
            .expect("existe");
        assert_eq!(preparation.resume_target, 0);

        let detail = finish_resume(
            &repo,
            &storage,
            preparation,
            ContinuationResult {
                output: "entrega final".to_owned(),
                model_used: Some("modelo-x".to_owned()),
                execution_mode: Some("CLOUD".to_owned()),
                error: None,
                duration_ms: 7,
                artifact: Some(ContinuationArtifact {
                    title: "Relatório".to_owned(),
                    kind: "markdown".to_owned(),
                    filename: "relatorio.md".to_owned(),
                    content: "# Relatório".as_bytes().to_vec(),
                    mime_type: "text/markdown".to_owned(),
                }),
            },
        )
        .expect("finalizar");

        assert_eq!(detail.run.status, "completed");
        assert_eq!(detail.run.model_used, "modelo-x");
        assert_eq!(detail.run.execution_mode, "CLOUD");
        assert_eq!(detail.run.final_summary, "entrega final");
        assert_eq!(detail.run.error_message, None);
        assert_eq!(detail.steps.len(), 5);
        assert_eq!(detail.steps[3].kind, "model");
        assert_eq!(detail.steps[3].title, "Continuação executada (modelo-x)");
        assert_eq!(
            detail.steps[3].input_summary,
            "Contexto de 1 passo(s) restaurado(s)"
        );
        assert_eq!(detail.steps[4].kind, "response");
        assert_eq!(detail.steps[4].duration_ms, 2);
        assert_eq!(detail.artifacts.len(), 1);
        assert_eq!(detail.artifacts[0].title, "Relatório");
        assert_eq!(detail.artifacts[0].preview_text, "# Relatório");
        let saved = storage
            .get_object(&detail.artifacts[0].storage_key)
            .expect("ler")
            .expect("existe");
        assert_eq!(saved, "# Relatório".as_bytes());
        assert!(detail.run.checkpoint_json.contains("model_step_id"));
    }

    #[test]
    fn retomada_com_erro_marca_run_como_falho() {
        let (repo, dir) = repo();
        let run = seed_run(&repo);
        let storage = LocalConfinedStorage::new(dir.path().join("artifacts")).expect("storage");
        let preparation = prepare_resume(&repo, &run.id, "ana", None, true)
            .expect("preparar")
            .expect("existe");
        let detail = finish_resume(
            &repo,
            &storage,
            preparation,
            ContinuationResult {
                output: String::new(),
                model_used: None,
                execution_mode: None,
                error: Some("provedor caiu".to_owned()),
                duration_ms: 3,
                artifact: None,
            },
        )
        .expect("finalizar");
        assert_eq!(detail.run.status, "failed");
        assert_eq!(detail.run.error_message.as_deref(), Some("provedor caiu"));
        assert_eq!(detail.steps.len(), 4);
        assert_eq!(detail.steps[3].status, "failed");
        assert_eq!(
            detail.steps[3].title,
            "Continuação interrompida (provedor indisponível)"
        );
    }

    #[test]
    fn alvo_clampa_e_prompt_do_servico() {
        assert_eq!(resume_target(None, 0), 0);
        assert_eq!(resume_target(None, 4), 3);
        assert_eq!(resume_target(Some(0), 4), 0);
        assert_eq!(resume_target(Some(9), 4), 3);
        assert_eq!(resume_target(Some(-1), 4), 0);

        let (repo, _dir) = repo();
        let run = seed_run(&repo);
        let steps = repo.list_agent_run_steps(&run.id).expect("passos");
        let prompt = continuation_prompt(&run, 1, &steps);
        assert!(prompt.starts_with("Retomada de execução durável a partir do checkpoint #2."));
        assert!(prompt.contains("Solicitação original: faça o relatório"));
        assert!(prompt.contains("#1 [plan] Passo 0: saída"));
        assert!(prompt
            .ends_with("Continue e conclua a entrega de forma clara e objetiva em português."));
        assert_eq!(
            continuation_system_instruction(&run),
            "Você é Maestro (@maestro) retomando uma execução interrompida a partir de um checkpoint persistido no banco do Calmon Studio."
        );
        assert!(local_replay_output(&run, 0, 2).contains("configure GEMINI_API_KEY"));
        assert!(local_fallback_output(0, 2, "timeout")
            .contains("não pôde ser concluída agora (timeout)"));
    }
}
