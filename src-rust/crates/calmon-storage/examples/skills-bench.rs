//! Benchmark Rust do repositório `skills` para a porta G4 (Node × Rust).
//!
//! Só é compilado com a feature `test-writable` (ver `[[example]]` no
//! Cargo.toml), como o `skills-equivalence`. Recebe o MESMO arquivo de
//! operações usado pelo lado Node (`scripts/bench/skills-node-vs-rust.mjs`):
//!
//! ```json
//! { "state": { "skills": [...], "agents": [...] }, "warmup": 360, "ops": [...] }
//! ```
//!
//! As primeiras `warmup` operações rodam sem cronometragem; as demais são
//! medidas com `Instant` por operação. O tempo de abertura do pool é medido
//! separadamente e NÃO entra nas amostras por operação (mesma regra do Node).
//!
//! Uso:
//! ```text
//! cargo run --release -p calmon-storage --features test-writable \
//!   --example skills-bench -- --db <copia.db> --ops <ops.json> --out <out.json>
//! ```

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Instant;

use calmon_storage::test_support::WritableDb;
use calmon_storage::{SkillUpsert, SkillsRepository, SkillsStateInput, SkillsSyncSnapshot};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

#[derive(Debug, Deserialize)]
struct BenchFile {
    #[serde(default)]
    state: SkillsStateInput,
    #[serde(default)]
    warmup: usize,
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
    #[serde(rename = "listSkillLinks")]
    ListSkillLinks {
        #[serde(default = "default_link_limit")]
        limit: i64,
    },
    #[serde(rename = "upsertSkill")]
    UpsertSkill { skill: SkillUpsert },
    #[serde(rename = "linkSkillToAgent")]
    LinkSkillToAgent {
        agent_role: String,
        skill_id: String,
        linked_at: String,
    },
    #[serde(rename = "toggleApproval")]
    ToggleApproval { id: String, now: String },
    #[serde(rename = "assignAgents")]
    AssignAgents {
        id: String,
        roles: Vec<String>,
        now: String,
    },
    #[serde(rename = "syncSkillsTx")]
    SyncSkillsTx {
        snapshot: SkillsSyncSnapshot,
        now: String,
    },
}

fn default_link_limit() -> i64 {
    2000
}

fn op_name(op: &Op) -> &'static str {
    match op {
        Op::ListSkills => "listSkills",
        Op::GetSkill { .. } => "getSkill",
        Op::ListSkillLinks { .. } => "listSkillLinks",
        Op::UpsertSkill { .. } => "upsertSkill",
        Op::LinkSkillToAgent { .. } => "linkSkillToAgent",
        Op::ToggleApproval { .. } => "toggleApproval",
        Op::AssignAgents { .. } => "assignAgents",
        Op::SyncSkillsTx { .. } => "syncSkillsTx",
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
        eprintln!("uso: skills-bench --db <copia.db> --ops <ops.json> --out <out.json>");
        std::process::exit(2);
    };

    let raw = std::fs::read_to_string(&ops_path).expect("ler ops.json");
    let file: BenchFile = serde_json::from_str(&raw).expect("parse ops.json");

    // Custo de abertura do pool/processo: medido à parte, fora das amostras.
    let open_start = Instant::now();
    let db = WritableDb::connect_for_test(&db_path)
        .await
        .expect("abrir banco de teste para escrita");
    let open_ms = open_start.elapsed().as_secs_f64() * 1000.0;

    let mut session = Session {
        repo: SkillsRepository::writable(db.path()).expect("abrir repositório de skills"),
        db,
        state: file.state,
    };

    let mut samples: BTreeMap<&'static str, Vec<f64>> = BTreeMap::new();
    let mut total_measured_ms = 0.0;
    for (index, op) in file.ops.iter().enumerate() {
        if index < file.warmup {
            run_op(&mut session, op)
                .await
                .expect("operação de warmup do benchmark");
            continue;
        }
        let start = Instant::now();
        run_op(&mut session, op)
            .await
            .expect("operação medida do benchmark");
        let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
        total_measured_ms += elapsed_ms;
        samples.entry(op_name(op)).or_default().push(elapsed_ms);
    }

    let counts = final_counts(session.db.pool()).await;
    let out = json!({
        "openMs": open_ms,
        "totalMeasuredMs": total_measured_ms,
        "samples": samples,
        "finalCounts": counts,
    });
    std::fs::write(
        &out_path,
        serde_json::to_string(&out).expect("serializar out.json"),
    )
    .expect("gravar out.json");
    session.db.close().await;
}

async fn final_counts(pool: &sqlx::SqlitePool) -> Value {
    let count = |sql: &'static str| async move {
        let row = sqlx::query(sql)
            .fetch_one(pool)
            .await
            .expect("contar linhas finais");
        row.try_get::<i64, _>("total").expect("total")
    };
    json!({
        "skills": count("SELECT COUNT(*) AS total FROM skills").await,
        "agents": count("SELECT COUNT(*) AS total FROM agents").await,
        "links": count("SELECT COUNT(*) AS total FROM agent_skills").await,
    })
}

/// Executa a operação e descarta o retorno.
///
/// O retorno não é serializado de propósito: o lado Node devolve referências a
/// objetos já montados pelo driver e não paga `JSON` por operação; converter o
/// retorno Rust para `serde_json::Value` mediria o harness, não o repositório.
/// O trabalho de banco (query + montagem das structs) continua dentro da
/// operação cronometrada, e o estado final é conferido pelo script Node.
async fn run_op(session: &mut Session, op: &Op) -> Result<(), calmon_storage::StorageError> {
    let repo = &session.repo;
    match op {
        Op::ListSkills => {
            repo.list_skills().await?;
        }
        Op::GetSkill { id } => {
            repo.get_skill(id).await?;
        }
        Op::ListSkillLinks { limit } => {
            repo.list_skill_links(*limit).await?;
        }
        Op::UpsertSkill { skill } => {
            repo.upsert_skill(skill).await?;
        }
        Op::LinkSkillToAgent {
            agent_role,
            skill_id,
            linked_at,
        } => {
            repo.link_skill_to_agent(agent_role, skill_id, linked_at)
                .await?;
        }
        Op::ToggleApproval { id, now } => {
            repo.toggle_approval(&mut session.state, id, now).await?;
        }
        Op::AssignAgents { id, roles, now } => {
            repo.assign_agents(&mut session.state, id, roles, now)
                .await?;
        }
        Op::SyncSkillsTx { snapshot, now } => {
            repo.sync_skills_tx(snapshot, now).await?;
        }
    }
    Ok(())
}
