//! Executor Rust da equivalência Node × Rust do domínio `studio-extensions`
//! (Lote M da Fase 4/5).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{"ops": [...]}`, roda as operações contra uma
//! CÓPIA de banco e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example studio-extensions-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::StudioExtensionsRepository;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default)]
    ops: Vec<Op>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
enum Op {
    #[serde(rename = "listFolders")]
    ListFolders { owner: String },
    #[serde(rename = "createFolder")]
    CreateFolder { owner: String, input: Value },
    #[serde(rename = "updateFolder")]
    UpdateFolder {
        owner: String,
        id: String,
        patch: Value,
    },
    #[serde(rename = "deleteFolder")]
    DeleteFolder { owner: String, id: String },
    #[serde(rename = "listProjects")]
    ListProjects { owner: String },
    #[serde(rename = "getProject")]
    GetProject {
        owner: String,
        id: String,
        #[serde(default = "default_true")]
        include_documents: bool,
    },
    #[serde(rename = "createProject")]
    CreateProject { owner: String, input: Value },
    #[serde(rename = "updateProject")]
    UpdateProject {
        owner: String,
        id: String,
        patch: Value,
    },
    #[serde(rename = "deleteProject")]
    DeleteProject { owner: String, id: String },
    #[serde(rename = "deleteProjectDocument")]
    DeleteProjectDocument {
        owner: String,
        project_id: String,
        doc_id: String,
    },
    #[serde(rename = "listPrompts")]
    ListPrompts { owner: String },
    #[serde(rename = "createPrompt")]
    CreatePrompt { owner: String, input: Value },
    #[serde(rename = "updatePrompt")]
    UpdatePrompt {
        owner: String,
        id: String,
        patch: Value,
    },
    #[serde(rename = "deletePrompt")]
    DeletePrompt { owner: String, id: String },
    #[serde(rename = "incrementPromptUsage")]
    IncrementPromptUsage { owner: String, id: String },
    #[serde(rename = "listPromptVersions")]
    ListPromptVersions { owner: String, prompt_id: String },
    #[serde(rename = "listArtifactVersions")]
    ListArtifactVersions { owner: String, artifact_id: String },
    #[serde(rename = "saveArtifactVersion")]
    SaveArtifactVersion {
        owner: String,
        artifact_id: String,
        input: Value,
    },
    #[serde(rename = "getUserQuota")]
    GetUserQuota { owner: String },
    #[serde(rename = "getUserQuotaUsageSnapshot")]
    GetUserQuotaUsageSnapshot { owner: String },
    #[serde(rename = "checkUserQuota")]
    CheckUserQuota { owner: String },
    #[serde(rename = "listAllUserQuotas")]
    ListAllUserQuotas,
    #[serde(rename = "upsertUserQuota")]
    UpsertUserQuota { owner: String, patch: Value },
    #[serde(rename = "listStudioPreferences")]
    ListStudioPreferences { owner: String },
    #[serde(rename = "recordStudioModuleVisit")]
    RecordStudioModuleVisit { owner: String, module_id: String },
    #[serde(rename = "toggleStudioModuleFavorite")]
    ToggleStudioModuleFavorite {
        owner: String,
        module_id: String,
        #[serde(default)]
        explicit_value: Option<bool>,
    },
}

fn default_true() -> bool {
    true
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListFolders { .. } => "listFolders",
        Op::CreateFolder { .. } => "createFolder",
        Op::UpdateFolder { .. } => "updateFolder",
        Op::DeleteFolder { .. } => "deleteFolder",
        Op::ListProjects { .. } => "listProjects",
        Op::GetProject { .. } => "getProject",
        Op::CreateProject { .. } => "createProject",
        Op::UpdateProject { .. } => "updateProject",
        Op::DeleteProject { .. } => "deleteProject",
        Op::DeleteProjectDocument { .. } => "deleteProjectDocument",
        Op::ListPrompts { .. } => "listPrompts",
        Op::CreatePrompt { .. } => "createPrompt",
        Op::UpdatePrompt { .. } => "updatePrompt",
        Op::DeletePrompt { .. } => "deletePrompt",
        Op::IncrementPromptUsage { .. } => "incrementPromptUsage",
        Op::ListPromptVersions { .. } => "listPromptVersions",
        Op::ListArtifactVersions { .. } => "listArtifactVersions",
        Op::SaveArtifactVersion { .. } => "saveArtifactVersion",
        Op::GetUserQuota { .. } => "getUserQuota",
        Op::GetUserQuotaUsageSnapshot { .. } => "getUserQuotaUsageSnapshot",
        Op::CheckUserQuota { .. } => "checkUserQuota",
        Op::ListAllUserQuotas => "listAllUserQuotas",
        Op::UpsertUserQuota { .. } => "upsertUserQuota",
        Op::ListStudioPreferences { .. } => "listStudioPreferences",
        Op::RecordStudioModuleVisit { .. } => "recordStudioModuleVisit",
        Op::ToggleStudioModuleFavorite { .. } => "toggleStudioModuleFavorite",
    }
}

fn optional(value: Option<Value>) -> Value {
    value.unwrap_or(Value::Null)
}

fn run(repo: &StudioExtensionsRepository, op: &Op) -> Result<Value, calmon_storage::StorageError> {
    match op {
        Op::ListFolders { owner } => repo.list_folders(owner),
        Op::CreateFolder { owner, input } => repo.create_folder(owner, input),
        Op::UpdateFolder { owner, id, patch } => {
            Ok(optional(repo.update_folder(owner, id, patch)?))
        }
        Op::DeleteFolder { owner, id } => Ok(json!(repo.delete_folder(owner, id)?)),
        Op::ListProjects { owner } => repo.list_projects(owner),
        Op::GetProject {
            owner,
            id,
            include_documents,
        } => Ok(optional(repo.get_project(owner, id, *include_documents)?)),
        Op::CreateProject { owner, input } => repo.create_project(owner, input),
        Op::UpdateProject { owner, id, patch } => {
            Ok(optional(repo.update_project(owner, id, patch)?))
        }
        Op::DeleteProject { owner, id } => Ok(json!(repo.delete_project(owner, id)?)),
        Op::DeleteProjectDocument {
            owner,
            project_id,
            doc_id,
        } => Ok(json!(
            repo.delete_project_document(owner, project_id, doc_id)?
        )),
        Op::ListPrompts { owner } => repo.list_prompts(owner),
        Op::CreatePrompt { owner, input } => repo.create_prompt(owner, input),
        Op::UpdatePrompt { owner, id, patch } => {
            Ok(optional(repo.update_prompt(owner, id, patch)?))
        }
        Op::DeletePrompt { owner, id } => Ok(json!(repo.delete_prompt(owner, id)?)),
        Op::IncrementPromptUsage { owner, id } => {
            Ok(json!(repo.increment_prompt_usage(owner, id)?))
        }
        Op::ListPromptVersions { owner, prompt_id } => repo.list_prompt_versions(owner, prompt_id),
        Op::ListArtifactVersions { owner, artifact_id } => {
            repo.list_artifact_versions(owner, artifact_id)
        }
        Op::SaveArtifactVersion {
            owner,
            artifact_id,
            input,
        } => repo.save_artifact_version(owner, artifact_id, input),
        Op::GetUserQuota { owner } => repo.get_user_quota(owner),
        Op::GetUserQuotaUsageSnapshot { owner } => repo.get_user_quota_usage_snapshot(owner),
        Op::CheckUserQuota { owner } => repo.check_user_quota(owner),
        Op::ListAllUserQuotas => repo.list_all_user_quotas(),
        Op::UpsertUserQuota { owner, patch } => repo.upsert_user_quota(owner, patch),
        Op::ListStudioPreferences { owner } => repo.list_studio_preferences(owner),
        Op::RecordStudioModuleVisit { owner, module_id } => {
            repo.record_studio_module_visit(owner, module_id)
        }
        Op::ToggleStudioModuleFavorite {
            owner,
            module_id,
            explicit_value,
        } => repo.toggle_studio_module_favorite(owner, module_id, *explicit_value),
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let mut db: Option<PathBuf> = None;
    let mut ops_file: Option<PathBuf> = None;
    let mut out_file: Option<PathBuf> = None;
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--db" => db = args.next().map(PathBuf::from),
            "--ops" => ops_file = args.next().map(PathBuf::from),
            "--out" => out_file = args.next().map(PathBuf::from),
            other => return Err(format!("argumento desconhecido: {other}").into()),
        }
    }
    let db = db.ok_or("--db é obrigatório")?;
    let ops_file = ops_file.ok_or("--ops é obrigatório")?;
    let out_file = out_file.ok_or("--out é obrigatório")?;

    let OpsFile { ops } = serde_json::from_str(&std::fs::read_to_string(ops_file)?)?;
    let repo = StudioExtensionsRepository::writable(&db)?;

    let mut results = Vec::new();
    for op in &ops {
        let name = op_name(op);
        match run(&repo, op) {
            Ok(result) => results.push(json!({ "op": name, "ok": true, "result": result })),
            Err(error) => {
                results.push(json!({
                    "op": name,
                    "ok": false,
                    "error": { "kind": "sql", "message": error.to_string() },
                }));
            }
        }
    }

    std::fs::write(
        out_file,
        serde_json::to_string_pretty(&json!({ "results": results }))?,
    )?;
    Ok(())
}
