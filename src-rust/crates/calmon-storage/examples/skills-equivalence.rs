//! Executor Rust da equivalência Node × Rust do domínio `skills`.
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml). Recebe um JSON `{ "state": {...}, "ops": [...] }`, roda as
//! operações contra uma CÓPIA de banco mantendo o mesmo estado em memória que
//! `serverState.skillsList/agentsList` no Node, e grava os resultados.
//!
//! Uso:
//! ```text
//! cargo run -p calmon-storage --features test-writable \
//!   --example skills-equivalence -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::path::PathBuf;

use calmon_storage::test_support::WritableDb;
use calmon_storage::{
    CreateSkillInput, SkillUpsert, SkillsRepository, SkillsStateInput, SkillsSyncSnapshot,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

#[derive(Debug, Deserialize)]
struct OpsFile {
    #[serde(default)]
    state: SkillsStateInput,
    #[serde(default)]
    ops: Vec<Op>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op")]
enum Op {
    #[serde(rename = "listSkills")]
    ListSkills,
    #[serde(rename = "getSkill")]
    GetSkill { id: String },
    #[serde(rename = "upsertSkill")]
    UpsertSkill { skill: SkillUpsert },
    #[serde(rename = "linkSkillToAgent")]
    LinkSkillToAgent {
        agent_role: String,
        skill_id: String,
        linked_at: String,
    },
    #[serde(rename = "listSkillLinks")]
    ListSkillLinks {
        #[serde(default = "default_link_limit")]
        limit: i64,
    },
    #[serde(rename = "createSkill")]
    CreateSkill { input: CreateSkillInput },
    #[serde(rename = "toggleApproval")]
    ToggleApproval { id: String, now: String },
    #[serde(rename = "assignAgents")]
    AssignAgents {
        id: String,
        roles: Vec<String>,
        now: String,
    },
    #[serde(rename = "saveSkillsSnapshot")]
    SaveSkillsSnapshot { payload: Value, now: String },
    #[serde(rename = "loadSkillsSnapshot")]
    LoadSkillsSnapshot,
    #[serde(rename = "syncSkillsTx")]
    SyncSkillsTx {
        snapshot: SkillsSyncSnapshot,
        now: String,
    },
    #[serde(rename = "syncSkillsTxBadLink")]
    SyncSkillsTxBadLink {
        snapshot: SkillsSyncSnapshot,
        now: String,
    },
    #[serde(rename = "generateSkillId")]
    GenerateSkillId,
    /// Sonda de schema (não é operação de repositório): DELETE real para
    /// provar a cascata de FK `skills -> agent_skills`.
    #[serde(rename = "deleteSkillRaw")]
    DeleteSkillRaw { id: String },
    #[serde(rename = "countLinksForSkill")]
    CountLinksForSkill { skill_id: String },
    #[serde(rename = "foreignKeyCheck")]
    ForeignKeyCheck,
    #[serde(rename = "quickCheck")]
    QuickCheck,
}

fn default_link_limit() -> i64 {
    2000
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListSkills => "listSkills",
        Op::GetSkill { .. } => "getSkill",
        Op::UpsertSkill { .. } => "upsertSkill",
        Op::LinkSkillToAgent { .. } => "linkSkillToAgent",
        Op::ListSkillLinks { .. } => "listSkillLinks",
        Op::CreateSkill { .. } => "createSkill",
        Op::ToggleApproval { .. } => "toggleApproval",
        Op::AssignAgents { .. } => "assignAgents",
        Op::SaveSkillsSnapshot { .. } => "saveSkillsSnapshot",
        Op::LoadSkillsSnapshot => "loadSkillsSnapshot",
        Op::SyncSkillsTx { .. } => "syncSkillsTx",
        Op::SyncSkillsTxBadLink { .. } => "syncSkillsTxBadLink",
        Op::GenerateSkillId => "generateSkillId",
        Op::DeleteSkillRaw { .. } => "deleteSkillRaw",
        Op::CountLinksForSkill { .. } => "countLinksForSkill",
        Op::ForeignKeyCheck => "foreignKeyCheck",
        Op::QuickCheck => "quickCheck",
    }
}

fn error_kind(message: &str) -> &'static str {
    let upper = message.to_ascii_uppercase();
    if upper.contains("FOREIGN KEY") {
        "fk"
    } else if upper.contains("UNIQUE") {
        "unique"
    } else {
        "sql"
    }
}

struct Session {
    repo: SkillsRepository,
    db: WritableDb,
    state: SkillsStateInput,
}

#[tokio::main]
async fn main() {
    let mut db_path: Option<PathBuf> = None;
    let mut ops_path: Option<PathBuf> = None;
    let mut out_path: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--db" => db_path = args.next().map(PathBuf::from),
            "--ops" => ops_path = args.next().map(PathBuf::from),
            "--out" => out_path = args.next().map(PathBuf::from),
            other => {
                eprintln!("argumento desconhecido: {other}");
                std::process::exit(2);
            }
        }
    }
    let (Some(db_path), Some(ops_path), Some(out_path)) = (db_path, ops_path, out_path) else {
        eprintln!("uso: skills-equivalence --db <copia.db> --ops <ops.json> --out <out.json>");
        std::process::exit(2);
    };

    let raw = std::fs::read_to_string(&ops_path).expect("ler ops.json");
    let file: OpsFile = serde_json::from_str(&raw).expect("parse ops.json");

    let db = WritableDb::connect_for_test(&db_path)
        .await
        .expect("abrir banco de teste para escrita");
    let mut session = Session {
        repo: SkillsRepository::writable(db.path()).expect("abrir repositório de skills"),
        db,
        state: file.state,
    };

    let mut results = Vec::with_capacity(file.ops.len());
    for op in &file.ops {
        let name = op_name(op);
        match run_op(&mut session, op).await {
            Ok(value) => results.push(json!({ "op": name, "ok": true, "result": value })),
            Err(err) => {
                let message = err.to_string();
                results.push(json!({
                    "op": name,
                    "ok": false,
                    "error": { "kind": error_kind(&message), "message": message },
                }));
            }
        }
    }

    let out = json!({ "results": results });
    std::fs::write(&out_path, serde_json::to_string_pretty(&out).unwrap())
        .expect("gravar out.json");
    session.db.close().await;
}

async fn run_op(session: &mut Session, op: &Op) -> Result<Value, calmon_storage::StorageError> {
    let repo = &session.repo;
    Ok(match op {
        Op::ListSkills => serde_json::to_value(repo.list_skills().await?)?,
        Op::GetSkill { id } => serde_json::to_value(repo.get_skill(id).await?)?,
        Op::UpsertSkill { skill } => {
            repo.upsert_skill(skill).await?;
            Value::Null
        }
        Op::LinkSkillToAgent {
            agent_role,
            skill_id,
            linked_at,
        } => json!(
            repo.link_skill_to_agent(agent_role, skill_id, linked_at)
                .await?
        ),
        Op::ListSkillLinks { limit } => serde_json::to_value(repo.list_skill_links(*limit).await?)?,
        Op::CreateSkill { input } => {
            serde_json::to_value(repo.create_skill(&mut session.state, input).await?)?
        }
        Op::ToggleApproval { id, now } => {
            serde_json::to_value(repo.toggle_approval(&mut session.state, id, now).await?)?
        }
        Op::AssignAgents { id, roles, now } => serde_json::to_value(
            repo.assign_agents(&mut session.state, id, roles, now)
                .await?,
        )?,
        Op::SaveSkillsSnapshot { payload, now } => {
            repo.save_skills_snapshot(payload, now).await?;
            Value::Null
        }
        Op::LoadSkillsSnapshot => serde_json::to_value(repo.load_skills_snapshot().await?)?,
        Op::SyncSkillsTx { snapshot, now } => {
            serde_json::to_value(repo.sync_skills_tx(snapshot, now).await?)?
        }
        Op::SyncSkillsTxBadLink { snapshot, now } => {
            serde_json::to_value(repo.sync_skills_tx_unvalidated(snapshot, now).await?)?
        }
        Op::GenerateSkillId => json!(repo.generate_skill_id().await?),
        Op::DeleteSkillRaw { id } => {
            let result = sqlx::query("DELETE FROM skills WHERE id = ?")
                .bind(id)
                .execute(session.db.pool())
                .await?;
            json!(result.rows_affected())
        }
        Op::CountLinksForSkill { skill_id } => {
            let row = sqlx::query("SELECT COUNT(*) AS total FROM agent_skills WHERE skill_id = ?")
                .bind(skill_id)
                .fetch_one(session.db.pool())
                .await?;
            json!(row.try_get::<i64, _>("total")?)
        }
        Op::ForeignKeyCheck => {
            let rows = sqlx::query("PRAGMA foreign_key_check")
                .fetch_all(session.db.pool())
                .await?;
            json!(rows.len())
        }
        Op::QuickCheck => {
            let row = sqlx::query("PRAGMA quick_check(1)")
                .fetch_one(session.db.pool())
                .await?;
            json!(row.try_get::<String, _>(0)?)
        }
    })
}
