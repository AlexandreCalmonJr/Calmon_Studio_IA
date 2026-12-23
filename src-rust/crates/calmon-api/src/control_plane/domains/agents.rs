//! Capacidades de agentes do Studio no control plane (ADR-017).
//!
//! Porte de `server/control-plane/capabilities/agents.ts`:
//! `studio.agents.list`, `create`, `update_tools`, `pause`, `resume`,
//! `rollback` e `versions`.
//!
//! O estado do Node (`serverState.agentsList` + `serverState.agentVersions`)
//! vive no SQLite compartilhado, nos namespaces `agents_list` e
//! `agent_versions` (array de pares `[role, [versões...]]`). Leituras abrem o
//! banco em modo READ-ONLY direto; escritas passam pelo [`DomainWriter`] sob o
//! lease `agents`, com `AgentsRepository::writable`, reutilizando os helpers de
//! leitura/gravação de `routes/agents.rs` (mesma normalização do boot do Node).
//!
//! Cada escrita registra a operação inversa no ledger de undo do gateway,
//! como `ctx.registerUndo` no Node.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use calmon_storage::{
    js_string, js_truthy, AgentsRepository, StorageError, AGENTS_LIST_NAMESPACE,
    AGENT_VERSIONS_NAMESPACE,
};
use serde_json::{json, Map, Value};

use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};
use crate::routes::agents::{
    js_strict_number_eq, js_version_plus_one, load_list_entries, load_map_entries,
    record_agent_version, save_versions, set_field, AgentsError,
};
use crate::writer::{DomainWriteError, DomainWriter};

/// Mensagem padrão quando o domínio `agents` não tem escritor Rust ligado.
pub const NO_WRITER_MESSAGE: &str =
    "Escritor Rust de agents não configurado (CALMON_RUST_WRITES=agents).";

/// Estado do domínio `studio.agents`: caminho do SQLite e escritor sob lease.
#[derive(Debug, Clone)]
pub struct AgentsDomainState {
    /// Caminho do banco compartilhado (leituras diretas, escritas sob lease).
    pub db_path: PathBuf,
    /// Escritor do domínio `agents`; `None` mantém leituras e nega escritas.
    pub writer: Option<Arc<DomainWriter>>,
}

impl AgentsDomainState {
    /// Construtor que espelha os campos públicos do estado.
    pub fn new(db_path: impl Into<PathBuf>, writer: Option<Arc<DomainWriter>>) -> Self {
        Self {
            db_path: db_path.into(),
            writer,
        }
    }
}

/// Mensagem clara para banco ausente (mesma do `writer.rs`).
fn missing_database(path: &Path) -> String {
    format!("Banco SQLite não encontrado em {}.", path.display())
}

/// Mensagem clara para erros do SQLite no domínio `agents`.
fn storage_message(err: StorageError) -> String {
    match err {
        StorageError::DatabaseMissing(path) => missing_database(&path),
        other => format!("Falha ao consultar o domínio agents no SQLite: {other}"),
    }
}

/// Lê do SQLite em conexão READ-ONLY, fora do runtime assíncrono.
async fn read_with<T, F>(state: &AgentsDomainState, op: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AgentsRepository) -> Result<T, String> + Send + 'static,
{
    let db_path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        if !db_path.is_file() {
            return Err(missing_database(&db_path));
        }
        let repo = AgentsRepository::read_only(&db_path).map_err(storage_message)?;
        op(&repo)
    })
    .await
    .map_err(|err| format!("Tarefa de leitura de agents falhou: {err}"))?
}

/// Executa a escrita sob o lease `agents` (sem escritor → erro claro).
async fn write_with<T, F>(state: &AgentsDomainState, op: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AgentsRepository) -> Result<T, String> + Send + 'static,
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
            let repo = AgentsRepository::writable(db_path).map_err(storage_message)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| format!("Tarefa de escrita de agents falhou: {err}"))?;
    match joined {
        Ok(value) => Ok(value),
        Err(DomainWriteError::Write(err)) => Err(err.into_api_error(domain).detail),
        Err(DomainWriteError::Domain(message)) => Err(message),
    }
}

fn read_agents(repo: &AgentsRepository) -> Result<Vec<Value>, String> {
    load_list_entries(repo, AGENTS_LIST_NAMESPACE).map_err(AgentsError::into_message)
}

fn read_versions(repo: &AgentsRepository) -> Result<Vec<(String, Value)>, String> {
    load_map_entries(repo, AGENT_VERSIONS_NAMESPACE).map_err(AgentsError::into_message)
}

fn save_agents(repo: &AgentsRepository, agents: &[Value]) -> Result<(), String> {
    repo.save_namespace(AGENTS_LIST_NAMESPACE, &Value::Array(agents.to_vec()))
        .map_err(storage_message)
}

fn save_agent_versions(
    repo: &AgentsRepository,
    versions: &[(String, Value)],
) -> Result<(), String> {
    save_versions(repo, versions).map_err(AgentsError::into_message)
}

fn find_agent_index(agents: &[Value], role: &str) -> Option<usize> {
    agents
        .iter()
        .position(|agent| agent.get("role").and_then(Value::as_str) == Some(role))
}

fn array_field(value: &Value, key: &str) -> Value {
    match value.get(key) {
        Some(Value::Array(items)) => Value::Array(items.clone()),
        _ => Value::Array(Vec::new()),
    }
}

/// `Object.assign(agent, snapshot)` para os campos do snapshot.
fn merge_fields(agent: &mut Value, snapshot: &Value) {
    let Value::Object(source) = snapshot else {
        return;
    };
    if !agent.is_object() {
        *agent = Value::Object(Map::new());
    }
    if let Value::Object(target) = agent {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
}

/// `alvo.campo = valor` ou remoção quando o Node atribuiria `undefined`.
fn assign_optional_field(agent: &mut Value, key: &str, value: Option<Value>) {
    match value {
        Some(value) => set_field(agent, key, value),
        None => {
            if let Value::Object(map) = agent {
                map.remove(key);
            }
        }
    }
}

/// Copia apenas os campos presentes (o JSON.stringify do Node omite
/// propriedades `undefined`).
fn copy_present_fields(target: &mut Map<String, Value>, source: &Value, keys: &[&str]) {
    for key in keys {
        if let Some(value) = source.get(*key) {
            target.insert((*key).to_owned(), value.clone());
        }
    }
}

/// `String(input.role).trim().toLowerCase().replace(/[^a-z0-9_]/g, '_')`.
fn normalize_role(raw: &str) -> String {
    raw.trim()
        .to_lowercase()
        .chars()
        .map(|character| {
            if character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect()
}

fn role_from_input(input: &Value) -> String {
    input.get("role").map(js_string).unwrap_or_default()
}

fn proper_name_of(value: &Value) -> String {
    value.get("proper_name").map(js_string).unwrap_or_default()
}

/// Registra os sete handlers do namespace `studio.agents` no gateway.
pub fn register(gateway: &mut ToolGateway, state: AgentsDomainState) -> AgentsDomainState {
    let s = state.clone();
    gateway.register_handler(
        "studio.agents.list",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { list(&s, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.agents.create",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.agents.update_tools",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { update_tools(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.agents.pause",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { pause(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.agents.resume",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { resume(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.agents.rollback",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { rollback(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.agents.versions",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { versions(&s, &input).await })
        }),
    );

    state
}

/// `studio.agents.list`: catálogo instalado com autonomia e ferramentas.
async fn list(state: &AgentsDomainState, _input: &Value) -> Result<Value, String> {
    read_with(state, |repo| {
        let agents = read_agents(repo)?;
        let entries: Vec<Value> = agents
            .iter()
            .map(|agent| {
                let mut out = Map::new();
                copy_present_fields(
                    &mut out,
                    agent,
                    &[
                        "role",
                        "name",
                        "proper_name",
                        "handle",
                        "category",
                        "autonomy_level",
                        "allowed_tools",
                        "version",
                    ],
                );
                Value::Object(out)
            })
            .collect();
        Ok(json!({ "total": agents.len(), "agents": entries }))
    })
    .await
}

/// `studio.agents.create`: cria um agente somente leitura no catálogo.
async fn create(
    state: &AgentsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let role = normalize_role(&role_from_input(input));
    let name = input.get("name").map(js_string).unwrap_or_default();
    let proper_name = input.get("proper_name").map(js_string).unwrap_or_default();
    let raw_handle = input.get("handle").map(js_string).unwrap_or_default();
    let handle = if raw_handle.starts_with('@') {
        raw_handle
    } else {
        format!("@{raw_handle}")
    };
    let category = match input.get("category") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "custom".to_owned(),
    };
    let mission = match input.get("mission") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "Agente criado pelo assistente.".to_owned(),
    };
    let strict_topic = match input.get("mission") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "Escopo definido pelo usuário".to_owned(),
    };
    let system_prompt = format!(
        "Você é {proper_name}. {}",
        match input.get("mission") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => String::new(),
        }
    )
    .trim()
    .to_owned();
    let now = ctx.now_iso();

    let mut record = Map::new();
    record.insert("role".to_owned(), Value::String(role.clone()));
    record.insert("name".to_owned(), Value::String(name));
    record.insert("proper_name".to_owned(), Value::String(proper_name.clone()));
    record.insert("handle".to_owned(), Value::String(handle));
    record.insert("category".to_owned(), Value::String(category));
    record.insert("mission".to_owned(), Value::String(mission));
    record.insert(
        "preferred_model".to_owned(),
        Value::String("gemini-4-hydrogen".to_owned()),
    );
    record.insert(
        "routing_policy".to_owned(),
        Value::String("auto_hybrid".to_owned()),
    );
    record.insert(
        "autonomy_level".to_owned(),
        Value::String("read_only".to_owned()),
    );
    record.insert("is_read_only".to_owned(), Value::Bool(true));
    record.insert("strict_focus".to_owned(), Value::Bool(true));
    record.insert("strict_topic".to_owned(), Value::String(strict_topic));
    record.insert("delegation_targets".to_owned(), Value::Array(Vec::new()));
    record.insert("allowed_tools".to_owned(), Value::Array(Vec::new()));
    record.insert("system_prompt".to_owned(), Value::String(system_prompt));
    record.insert(
        "mascot".to_owned(),
        json!({
            "id": "assistant_orb",
            "color": "#38bdf8",
            "accessory": "none",
            "mood": "idle",
        }),
    );
    record.insert("is_custom".to_owned(), Value::Bool(true));
    record.insert("version".to_owned(), Value::from(1));
    record.insert("updated_at".to_owned(), Value::String(now.clone()));
    let record = Value::Object(record);

    let role_for_op = role.clone();
    let record_for_op = record.clone();
    let now_for_op = now.clone();
    let created = write_with(state, move |repo| {
        let mut agents = read_agents(repo)?;
        if find_agent_index(&agents, &role_for_op).is_some() {
            return Err(format!("Já existe um agente com o role {role_for_op}."));
        }
        agents.push(record_for_op.clone());
        let mut versions = read_versions(repo)?;
        record_agent_version(
            &mut versions,
            &record_for_op,
            "Criação via Control Plane",
            &now_for_op,
        );
        save_agents(repo, &agents)?;
        save_agent_versions(repo, &versions)?;
        Ok(record_for_op)
    })
    .await?;

    let undo_state = state.clone();
    let undo_role = role.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Excluir agente {proper_name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_role = undo_role.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut agents = read_agents(repo)?;
                    let before = agents.len();
                    agents.retain(|agent| {
                        agent.get("role").and_then(Value::as_str) != Some(undo_role.as_str())
                    });
                    if agents.len() == before {
                        return Ok(());
                    }
                    save_agents(repo, &agents)
                })
                .await
            })
        }),
    ));

    Ok(json!({
        "agent": created,
        "paused": true,
        "note": "Agente criado em modo somente leitura.",
    }))
}

/// `studio.agents.update_tools`: substitui `allowed_tools` e registra versão.
async fn update_tools(
    state: &AgentsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let role = role_from_input(input);
    let tools = match input.get("allowed_tools") {
        Some(Value::Array(items)) => Value::Array(items.clone()),
        _ => Value::Array(Vec::new()),
    };
    let now = ctx.now_iso();
    let role_for_op = role.clone();
    let tools_for_op = tools.clone();
    let now_for_op = now.clone();

    let (updated, previous_tools) = write_with(state, move |repo| {
        let mut agents = read_agents(repo)?;
        let index = find_agent_index(&agents, &role_for_op)
            .ok_or_else(|| "Agente não encontrado.".to_owned())?;
        let current = agents[index].clone();
        let previous_tools = array_field(&current, "allowed_tools");
        let mut updated = current.clone();
        set_field(&mut updated, "allowed_tools", tools_for_op);
        set_field(
            &mut updated,
            "version",
            js_version_plus_one(current.get("version")),
        );
        set_field(
            &mut updated,
            "updated_at",
            Value::String(now_for_op.clone()),
        );
        agents[index] = updated.clone();

        let mut versions = read_versions(repo)?;
        record_agent_version(
            &mut versions,
            &updated,
            "allowed_tools atualizadas via Control Plane",
            &now_for_op,
        );
        save_agents(repo, &agents)?;
        save_agent_versions(repo, &versions)?;
        Ok((updated, previous_tools))
    })
    .await?;

    let proper_name = proper_name_of(&updated);
    let undo_role = updated
        .get("role")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| role.clone());
    let undo_state = state.clone();
    let undo_clock = ctx.clock.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Restaurar ferramentas de {proper_name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_role = undo_role.clone();
            let previous_tools = previous_tools.clone();
            let now = undo_clock.now_iso();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut agents = read_agents(repo)?;
                    let Some(index) = find_agent_index(&agents, &undo_role) else {
                        return Ok(());
                    };
                    let current = agents[index].clone();
                    let mut restored = current.clone();
                    set_field(&mut restored, "allowed_tools", previous_tools);
                    set_field(
                        &mut restored,
                        "version",
                        js_version_plus_one(current.get("version")),
                    );
                    set_field(&mut restored, "updated_at", Value::String(now));
                    agents[index] = restored;
                    save_agents(repo, &agents)
                })
                .await
            })
        }),
    ));

    let mut out = Map::new();
    if let Some(role_value) = updated.get("role") {
        out.insert("role".to_owned(), role_value.clone());
    }
    out.insert(
        "allowed_tools".to_owned(),
        updated
            .get("allowed_tools")
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new())),
    );
    if let Some(version) = updated.get("version") {
        out.insert("version".to_owned(), version.clone());
    }
    Ok(Value::Object(out))
}

/// `studio.agents.pause`: remove ferramentas e força modo somente leitura.
async fn pause(
    state: &AgentsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let role = role_from_input(input);
    let now = ctx.now_iso();
    let role_for_op = role.clone();
    let now_for_op = now.clone();

    let (updated, previous_tools, previous_autonomy, previous_read_only) =
        write_with(state, move |repo| {
            let mut agents = read_agents(repo)?;
            let index = find_agent_index(&agents, &role_for_op)
                .ok_or_else(|| "Agente não encontrado.".to_owned())?;
            let current = agents[index].clone();
            let previous_tools = array_field(&current, "allowed_tools");
            let previous_autonomy = current.get("autonomy_level").cloned();
            let previous_read_only = current.get("is_read_only").cloned();

            let mut updated = current;
            set_field(&mut updated, "allowed_tools", Value::Array(Vec::new()));
            set_field(
                &mut updated,
                "autonomy_level",
                Value::String("read_only".to_owned()),
            );
            set_field(&mut updated, "is_read_only", Value::Bool(true));
            set_field(&mut updated, "updated_at", Value::String(now_for_op));
            agents[index] = updated.clone();
            save_agents(repo, &agents)?;
            Ok((
                updated,
                previous_tools,
                previous_autonomy,
                previous_read_only,
            ))
        })
        .await?;

    let proper_name = proper_name_of(&updated);
    let undo_role = updated
        .get("role")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| role.clone());
    let undo_state = state.clone();
    let undo_clock = ctx.clock.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Retomar agente {proper_name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_role = undo_role.clone();
            let previous_tools = previous_tools.clone();
            let previous_autonomy = previous_autonomy.clone();
            let previous_read_only = previous_read_only.clone();
            let now = undo_clock.now_iso();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut agents = read_agents(repo)?;
                    let Some(index) = find_agent_index(&agents, &undo_role) else {
                        return Ok(());
                    };
                    let mut restored = agents[index].clone();
                    set_field(&mut restored, "allowed_tools", previous_tools);
                    assign_optional_field(&mut restored, "autonomy_level", previous_autonomy);
                    assign_optional_field(&mut restored, "is_read_only", previous_read_only);
                    set_field(&mut restored, "updated_at", Value::String(now));
                    agents[index] = restored;
                    save_agents(repo, &agents)
                })
                .await
            })
        }),
    ));

    let mut out = Map::new();
    if let Some(role_value) = updated.get("role") {
        out.insert("role".to_owned(), role_value.clone());
    }
    out.insert("paused".to_owned(), Value::Bool(true));
    Ok(Value::Object(out))
}

/// `studio.agents.resume`: restaura ferramentas da versão do topo.
async fn resume(
    state: &AgentsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let role = role_from_input(input);
    let now = ctx.now_iso();
    let role_for_op = role.clone();
    let now_for_op = now.clone();

    let (updated, previous_tools, previous_autonomy, previous_read_only) =
        write_with(state, move |repo| {
            let mut agents = read_agents(repo)?;
            let index = find_agent_index(&agents, &role_for_op)
                .ok_or_else(|| "Agente não encontrado.".to_owned())?;
            let current = agents[index].clone();
            let agent_role = current
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or(role_for_op.as_str())
                .to_owned();
            let versions = read_versions(repo)?;
            let snapshot = versions
                .iter()
                .find(|(key, _)| key == &agent_role)
                .and_then(|(_, value)| value.as_array())
                .and_then(|items| items.first())
                .map(|entry| entry.get("snapshot").cloned().unwrap_or(Value::Null))
                .filter(js_truthy)
                .ok_or_else(|| "Sem versão para restaurar.".to_owned())?;

            let previous_tools = array_field(&current, "allowed_tools");
            let previous_autonomy = current.get("autonomy_level").cloned();
            let previous_read_only = current.get("is_read_only").cloned();

            let next_tools = match snapshot.get("allowed_tools") {
                Some(Value::Array(items)) => Value::Array(items.clone()),
                Some(Value::String(text)) if !text.is_empty() => Value::Array(
                    text.chars()
                        .map(|character| Value::String(character.to_string()))
                        .collect(),
                ),
                _ => Value::Array(Vec::new()),
            };
            let next_autonomy = match snapshot.get("autonomy_level") {
                Some(value) if js_truthy(value) => value.clone(),
                _ => Value::String("read_only".to_owned()),
            };
            let next_read_only =
                Value::Bool(snapshot.get("is_read_only").map(js_truthy).unwrap_or(false));

            let mut updated = current;
            set_field(&mut updated, "allowed_tools", next_tools);
            set_field(&mut updated, "autonomy_level", next_autonomy);
            set_field(&mut updated, "is_read_only", next_read_only);
            set_field(&mut updated, "updated_at", Value::String(now_for_op));
            agents[index] = updated.clone();
            save_agents(repo, &agents)?;
            Ok((
                updated,
                previous_tools,
                previous_autonomy,
                previous_read_only,
            ))
        })
        .await?;

    let proper_name = proper_name_of(&updated);
    let undo_role = updated
        .get("role")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| role.clone());
    let undo_state = state.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Repausar agente {proper_name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_role = undo_role.clone();
            let previous_tools = previous_tools.clone();
            let previous_autonomy = previous_autonomy.clone();
            let previous_read_only = previous_read_only.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut agents = read_agents(repo)?;
                    let Some(index) = find_agent_index(&agents, &undo_role) else {
                        return Ok(());
                    };
                    let mut restored = agents[index].clone();
                    set_field(&mut restored, "allowed_tools", previous_tools);
                    assign_optional_field(&mut restored, "autonomy_level", previous_autonomy);
                    assign_optional_field(&mut restored, "is_read_only", previous_read_only);
                    agents[index] = restored;
                    save_agents(repo, &agents)
                })
                .await
            })
        }),
    ));

    let mut out = Map::new();
    if let Some(role_value) = updated.get("role") {
        out.insert("role".to_owned(), role_value.clone());
    }
    out.insert("resumed".to_owned(), Value::Bool(true));
    out.insert(
        "allowed_tools".to_owned(),
        updated
            .get("allowed_tools")
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new())),
    );
    Ok(Value::Object(out))
}

/// `studio.agents.rollback`: restaura o snapshot de uma versão (ou do topo).
async fn rollback(
    state: &AgentsDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let role = role_from_input(input);
    let requested_version = input
        .get("version")
        .filter(|value| js_truthy(value))
        .cloned();
    let now = ctx.now_iso();
    let role_for_op = role.clone();
    let now_for_op = now.clone();

    let (restored, current, target_version) = write_with(state, move |repo| {
        let mut agents = read_agents(repo)?;
        let index = find_agent_index(&agents, &role_for_op)
            .ok_or_else(|| "Agente não encontrado.".to_owned())?;
        let current = agents[index].clone();
        let agent_role = current
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or(role_for_op.as_str())
            .to_owned();
        let versions = read_versions(repo)?;
        let history = versions
            .iter()
            .find(|(key, _)| key == &agent_role)
            .and_then(|(_, value)| value.as_array().cloned())
            .unwrap_or_default();
        let target = match &requested_version {
            Some(version) => {
                let target_number = version.as_f64().unwrap_or(f64::NAN);
                history
                    .iter()
                    .find(|entry| js_strict_number_eq(entry.get("version"), target_number))
                    .cloned()
            }
            None => history.first().cloned(),
        };
        let target = target.ok_or_else(|| "Versão não encontrada.".to_owned())?;
        let snapshot = target
            .get("snapshot")
            .filter(|value| js_truthy(value))
            .cloned()
            .ok_or_else(|| "Versão não encontrada.".to_owned())?;

        let mut restored = current.clone();
        merge_fields(&mut restored, &snapshot);
        let next_version = js_version_plus_one(restored.get("version"));
        set_field(&mut restored, "version", next_version);
        set_field(&mut restored, "updated_at", Value::String(now_for_op));
        agents[index] = restored.clone();
        save_agents(repo, &agents)?;
        Ok((restored, current, target.get("version").cloned()))
    })
    .await?;

    let proper_name = proper_name_of(&restored);
    let undo_role = restored
        .get("role")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| role.clone());
    let undo_state = state.clone();
    ctx.register_undo(UndoRegistration::new(
        format!("Reverter rollback de {proper_name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_role = undo_role.clone();
            let current = current.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut agents = read_agents(repo)?;
                    let Some(index) = find_agent_index(&agents, &undo_role) else {
                        return Ok(());
                    };
                    let mut restored = agents[index].clone();
                    merge_fields(&mut restored, &current);
                    agents[index] = restored;
                    save_agents(repo, &agents)
                })
                .await
            })
        }),
    ));

    let mut out = Map::new();
    if let Some(role_value) = restored.get("role") {
        out.insert("role".to_owned(), role_value.clone());
    }
    if let Some(version) = target_version {
        out.insert("restored_version".to_owned(), version);
    }
    if let Some(version) = restored.get("version") {
        out.insert("version".to_owned(), version.clone());
    }
    Ok(Value::Object(out))
}

/// `studio.agents.versions`: histórico resumido de versões de um agente.
async fn versions(state: &AgentsDomainState, input: &Value) -> Result<Value, String> {
    let role = role_from_input(input);
    let role_for_op = role.clone();
    read_with(state, move |repo| {
        let map = read_versions(repo)?;
        let history = map
            .iter()
            .find(|(key, _)| key == &role_for_op)
            .and_then(|(_, value)| value.as_array().cloned())
            .unwrap_or_default();
        let entries: Vec<Value> = history
            .iter()
            .map(|entry| {
                let mut out = Map::new();
                copy_present_fields(&mut out, entry, &["version", "saved_at", "summary"]);
                Value::Object(out)
            })
            .collect();
        Ok(json!({
            "role": role_for_op,
            "versions": entries,
        }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    use calmon_storage::{WriterCoordinator, AGENTS_LIST_NAMESPACE, AGENT_VERSIONS_NAMESPACE};
    use serde_json::json;
    use tempfile::TempDir;

    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::registry::CapabilityRegistry;
    use crate::control_plane::types::{
        ActorRole, AutonomyLevel, ExecutionStatus, ToolContext, ToolResult, ToolSource,
    };
    use crate::writer::DomainWriter;

    const T0: i64 = 1_700_000_000_000;
    const NOW: &str = "2023-11-14T22:13:20.000Z";

    fn admin_ctx() -> ToolContext {
        ToolContext {
            request_id: "req_agents".to_owned(),
            actor: "tester".to_owned(),
            user_id: "tester".to_owned(),
            role: ActorRole::Admin,
            source: ToolSource::Api,
            autonomy: AutonomyLevel::Autonomous,
            scopes: vec!["*".to_owned()],
            session_id: None,
            approval_id: None,
        }
    }

    fn initial_agents() -> Value {
        json!([
            {
                "role": "tutor",
                "name": "Tutor",
                "proper_name": "Tutor",
                "handle": "@tutor",
                "category": "educacao",
                "mission": "Ensinar com clareza",
                "preferred_model": "gemini-4-hydrogen",
                "routing_policy": "auto_hybrid",
                "autonomy_level": "ask_approval",
                "is_read_only": false,
                "strict_focus": false,
                "strict_topic": "",
                "delegation_targets": [],
                "allowed_tools": ["read_file"],
                "system_prompt": "Você é Tutor.",
                "mascot": {"id": "assistant_orb", "color": "#38bdf8", "accessory": "none", "mood": "idle"},
                "is_custom": false,
                "version": 2,
                "updated_at": "2023-11-14T00:00:00.000Z"
            },
            {
                "role": "pesquisador",
                "name": "Pesquisador",
                "proper_name": "Pesquisador",
                "handle": "@pesquisador",
                "category": "pesquisa",
                "mission": "Pesquisar",
                "preferred_model": "gemini-4-hydrogen",
                "routing_policy": "auto_hybrid",
                "autonomy_level": "autonomous",
                "is_read_only": false,
                "strict_focus": false,
                "strict_topic": "",
                "delegation_targets": [],
                "allowed_tools": ["search_code"],
                "system_prompt": "Você é Pesquisador.",
                "mascot": {"id": "assistant_orb", "color": "#38bdf8", "accessory": "none", "mood": "idle"},
                "is_custom": false,
                "version": 1,
                "updated_at": "2023-11-14T00:00:00.000Z"
            }
        ])
    }

    fn initial_versions() -> Value {
        json!([
            [
                "tutor",
                [
                    {
                        "version": 2,
                        "saved_at": "2023-11-14T00:00:00.000Z",
                        "summary": "Versão 2",
                        "snapshot": {
                            "name": "Tutor",
                            "proper_name": "Tutor",
                            "handle": "@tutor",
                            "mission": "Ensinar com clareza",
                            "system_prompt": "Você é Tutor.",
                            "preferred_model": "gemini-4-hydrogen",
                            "routing_policy": "auto_hybrid",
                            "autonomy_level": "ask_approval",
                            "is_read_only": false,
                            "strict_focus": false,
                            "strict_topic": "",
                            "delegation_targets": [],
                            "allowed_tools": ["read_file"],
                            "mascot": {"id": "assistant_orb", "color": "#38bdf8", "accessory": "none", "mood": "idle"}
                        }
                    },
                    {
                        "version": 1,
                        "saved_at": "2023-11-13T00:00:00.000Z",
                        "summary": "Versão 1",
                        "snapshot": {
                            "name": "Tutor",
                            "proper_name": "Tutor",
                            "handle": "@tutor",
                            "mission": "Ensinar",
                            "system_prompt": "Você é Tutor.",
                            "preferred_model": "gemini-4-hydrogen",
                            "routing_policy": "auto_hybrid",
                            "autonomy_level": "read_only",
                            "is_read_only": true,
                            "strict_focus": false,
                            "strict_topic": "",
                            "delegation_targets": [],
                            "allowed_tools": [],
                            "mascot": {"id": "assistant_orb", "color": "#38bdf8", "accessory": "none", "mood": "idle"}
                        }
                    }
                ]
            ]
        ])
    }

    struct Fixture {
        db_path: PathBuf,
        _dir: TempDir,
    }

    fn seeded_db() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("brain.db");
        std::fs::write(&db_path, []).unwrap();
        calmon_storage::ChatRepository::writable(&db_path)
            .unwrap()
            .connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        let repo = AgentsRepository::writable(&db_path).unwrap();
        repo.save_namespace(AGENTS_LIST_NAMESPACE, &initial_agents())
            .unwrap();
        repo.save_namespace(AGENT_VERSIONS_NAMESPACE, &initial_versions())
            .unwrap();
        Fixture { db_path, _dir: dir }
    }

    fn writer_for(db_path: &Path) -> (Arc<DomainWriter>, TempDir) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = Arc::new(DomainWriter::new(
            "agents",
            db_path,
            Arc::new(WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(500),
        ));
        (writer, lease_dir)
    }

    fn gateway_with(writer: Option<Arc<DomainWriter>>, db_path: PathBuf) -> Arc<ToolGateway> {
        let mut gateway = ToolGateway::new(
            Arc::new(CapabilityRegistry::embedded().clone()),
            Arc::new(FixedClock::new(T0)),
            Arc::new(SequentialIdSource::new(0)),
        );
        let _ = register(&mut gateway, AgentsDomainState { db_path, writer });
        Arc::new(gateway)
    }

    async fn invoke(gateway: &ToolGateway, capability_id: &str, input: Value) -> ToolResult {
        gateway
            .invoke_capability(capability_id, Some(input), &admin_ctx(), None)
            .await
    }

    fn load_agents(db_path: &Path) -> Vec<Value> {
        let repo = AgentsRepository::read_only(db_path).unwrap();
        repo.load_namespace::<Vec<Value>>(AGENTS_LIST_NAMESPACE)
            .unwrap()
            .unwrap()
    }

    fn load_versions(db_path: &Path) -> Value {
        let repo = AgentsRepository::read_only(db_path).unwrap();
        repo.load_namespace::<Value>(AGENT_VERSIONS_NAMESPACE)
            .unwrap()
            .unwrap_or(Value::Null)
    }

    #[tokio::test]
    async fn list_e_versions_leem_do_sqlite() {
        let fixture = seeded_db();
        let gateway = gateway_with(None, fixture.db_path.clone());

        let listed = invoke(&gateway, "studio.agents.list", json!({})).await;
        assert_eq!(listed.status, ExecutionStatus::Executed);
        assert!(listed.ok);
        let output = listed.output.unwrap();
        assert_eq!(output["total"], 2);
        assert_eq!(output["agents"][0]["role"], "tutor");
        assert_eq!(output["agents"][0]["name"], "Tutor");
        assert_eq!(output["agents"][0]["proper_name"], "Tutor");
        assert_eq!(output["agents"][0]["handle"], "@tutor");
        assert_eq!(output["agents"][0]["category"], "educacao");
        assert_eq!(output["agents"][0]["autonomy_level"], "ask_approval");
        assert_eq!(output["agents"][0]["allowed_tools"], json!(["read_file"]));
        assert_eq!(output["agents"][0]["version"], 2);
        assert!(output["agents"][0].get("mission").is_none());

        let versions = invoke(
            &gateway,
            "studio.agents.versions",
            json!({ "role": "tutor" }),
        )
        .await;
        assert!(versions.ok);
        let output = versions.output.unwrap();
        assert_eq!(output["role"], "tutor");
        assert_eq!(output["versions"].as_array().unwrap().len(), 2);
        assert_eq!(output["versions"][0]["version"], 2);
        assert_eq!(
            output["versions"][0]["saved_at"],
            "2023-11-14T00:00:00.000Z"
        );
        assert_eq!(output["versions"][0]["summary"], "Versão 2");
        assert!(output["versions"][0].get("snapshot").is_none());

        let empty = invoke(
            &gateway,
            "studio.agents.versions",
            json!({ "role": "inexistente" }),
        )
        .await;
        assert!(empty.ok);
        assert_eq!(empty.output.unwrap()["versions"], json!([]));
    }

    #[tokio::test]
    async fn create_grava_agente_e_versao_e_desfaz() {
        let fixture = seeded_db();
        let (writer, _lease) = writer_for(&fixture.db_path);
        let gateway = gateway_with(Some(writer), fixture.db_path.clone());

        let created = invoke(
            &gateway,
            "studio.agents.create",
            json!({
                "role": "  Meu-Agente 1  ",
                "name": "Meu Agente",
                "proper_name": "Meu Agente",
                "handle": "meuagente",
                "mission": "Resolver tarefas",
                "category": "produtividade",
                "allowed_tools": ["read_file"]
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
        assert_eq!(output["paused"], true);
        assert_eq!(output["note"], "Agente criado em modo somente leitura.");
        let agent = &output["agent"];
        assert_eq!(agent["role"], "meu_agente_1");
        assert_eq!(agent["name"], "Meu Agente");
        assert_eq!(agent["proper_name"], "Meu Agente");
        assert_eq!(agent["handle"], "@meuagente");
        assert_eq!(agent["category"], "produtividade");
        assert_eq!(agent["mission"], "Resolver tarefas");
        assert_eq!(agent["preferred_model"], "gemini-4-hydrogen");
        assert_eq!(agent["routing_policy"], "auto_hybrid");
        assert_eq!(agent["autonomy_level"], "read_only");
        assert_eq!(agent["is_read_only"], true);
        assert_eq!(agent["strict_focus"], true);
        assert_eq!(agent["strict_topic"], "Resolver tarefas");
        assert_eq!(agent["delegation_targets"], json!([]));
        assert_eq!(agent["allowed_tools"], json!([]));
        assert_eq!(
            agent["system_prompt"],
            "Você é Meu Agente. Resolver tarefas"
        );
        assert_eq!(
            agent["mascot"],
            json!({"id":"assistant_orb","color":"#38bdf8","accessory":"none","mood":"idle"})
        );
        assert_eq!(agent["is_custom"], true);
        assert_eq!(agent["version"], 1);
        assert_eq!(agent["updated_at"], NOW);

        let agents = load_agents(&fixture.db_path);
        assert_eq!(agents.len(), 3);
        assert_eq!(agents[2]["role"], "meu_agente_1");
        let versions = load_versions(&fixture.db_path);
        let entry = versions
            .as_array()
            .unwrap()
            .iter()
            .find(|pair| pair[0] == "meu_agente_1")
            .unwrap();
        assert_eq!(entry[1][0]["version"], 1);
        assert_eq!(entry[1][0]["summary"], "Criação via Control Plane");
        assert_eq!(entry[1][0]["snapshot"]["proper_name"], "Meu Agente");
        assert_eq!(entry[1][0]["snapshot"]["allowed_tools"], json!([]));

        let duplicate = invoke(
            &gateway,
            "studio.agents.create",
            json!({
                "role": "meu_agente_1",
                "name": "Outro",
                "proper_name": "Outro",
                "handle": "@outro"
            }),
        )
        .await;
        assert!(!duplicate.ok);
        assert_eq!(duplicate.status, ExecutionStatus::Failed);
        assert_eq!(
            duplicate.error.as_deref(),
            Some("Já existe um agente com o role meu_agente_1.")
        );
        assert_eq!(load_agents(&fixture.db_path).len(), 3);

        let undo_id = created.undo_id.expect("undo registrado");
        let outcome = gateway.perform_undo(&undo_id).await;
        assert!(outcome.ok, "{:?}", outcome.error);
        let agents = load_agents(&fixture.db_path);
        assert_eq!(agents.len(), 2);
        assert!(agents.iter().all(|agent| agent["role"] != "meu_agente_1"));
        // O histórico de versões não é removido pelo undo (como no Node).
        assert_eq!(load_versions(&fixture.db_path).as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn create_defaults_do_node() {
        let fixture = seeded_db();
        let (writer, _lease) = writer_for(&fixture.db_path);
        let gateway = gateway_with(Some(writer), fixture.db_path.clone());

        let created = invoke(
            &gateway,
            "studio.agents.create",
            json!({
                "role": "sem_defaults",
                "name": "Sem Defaults",
                "proper_name": "Sem Defaults",
                "handle": "@sem_defaults"
            }),
        )
        .await;
        assert!(created.ok, "{:?}", created.error);
        let agent = &created.output.unwrap()["agent"];
        assert_eq!(agent["category"], "custom");
        assert_eq!(agent["mission"], "Agente criado pelo assistente.");
        assert_eq!(agent["strict_topic"], "Escopo definido pelo usuário");
        assert_eq!(agent["system_prompt"], "Você é Sem Defaults.");
    }

    #[tokio::test]
    async fn update_tools_atualiza_versao_e_desfaz() {
        let fixture = seeded_db();
        let (writer, _lease) = writer_for(&fixture.db_path);
        let gateway = gateway_with(Some(writer), fixture.db_path.clone());

        let updated = invoke(
            &gateway,
            "studio.agents.update_tools",
            json!({ "role": "tutor", "allowed_tools": ["read_file", "run_tests"] }),
        )
        .await;
        assert!(updated.ok, "{:?}", updated.error);
        let output = updated.output.clone().unwrap();
        assert_eq!(
            output,
            json!({
                "role": "tutor",
                "allowed_tools": ["read_file", "run_tests"],
                "version": 3
            })
        );

        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["allowed_tools"], json!(["read_file", "run_tests"]));
        assert_eq!(agent["version"], 3);
        assert_eq!(agent["updated_at"], NOW);
        let versions = load_versions(&fixture.db_path);
        let tutor = versions
            .as_array()
            .unwrap()
            .iter()
            .find(|pair| pair[0] == "tutor")
            .unwrap();
        assert_eq!(tutor[1].as_array().unwrap().len(), 3);
        assert_eq!(tutor[1][0]["version"], 3);
        assert_eq!(
            tutor[1][0]["summary"],
            "allowed_tools atualizadas via Control Plane"
        );
        assert_eq!(
            tutor[1][0]["snapshot"]["allowed_tools"],
            json!(["read_file", "run_tests"])
        );

        let missing = invoke(
            &gateway,
            "studio.agents.update_tools",
            json!({ "role": "fantasma", "allowed_tools": [] }),
        )
        .await;
        assert!(!missing.ok);
        assert_eq!(missing.error.as_deref(), Some("Agente não encontrado."));

        let outcome = gateway.perform_undo(&updated.undo_id.expect("undo")).await;
        assert!(outcome.ok, "{:?}", outcome.error);
        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["allowed_tools"], json!(["read_file"]));
        assert_eq!(agent["version"], 4);
        assert_eq!(agent["updated_at"], NOW);
        // O undo não registra nova versão (como no Node).
        let versions = load_versions(&fixture.db_path);
        let tutor = versions
            .as_array()
            .unwrap()
            .iter()
            .find(|pair| pair[0] == "tutor")
            .unwrap();
        assert_eq!(tutor[1].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn pause_persiste_e_desfaz() {
        let fixture = seeded_db();
        let (writer, _lease) = writer_for(&fixture.db_path);
        let gateway = gateway_with(Some(writer), fixture.db_path.clone());

        let paused = invoke(&gateway, "studio.agents.pause", json!({ "role": "tutor" })).await;
        assert!(paused.ok, "{:?}", paused.error);
        assert_eq!(
            paused.output.clone().unwrap(),
            json!({ "role": "tutor", "paused": true })
        );
        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["allowed_tools"], json!([]));
        assert_eq!(agent["autonomy_level"], "read_only");
        assert_eq!(agent["is_read_only"], true);
        assert_eq!(agent["version"], 2);
        assert_eq!(agent["updated_at"], NOW);

        let outcome = gateway.perform_undo(&paused.undo_id.expect("undo")).await;
        assert!(outcome.ok, "{:?}", outcome.error);
        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["allowed_tools"], json!(["read_file"]));
        assert_eq!(agent["autonomy_level"], "ask_approval");
        assert_eq!(agent["is_read_only"], false);
        assert_eq!(agent["updated_at"], NOW);
    }

    #[tokio::test]
    async fn resume_restaura_top_e_desfaz() {
        let fixture = seeded_db();
        let (writer, _lease) = writer_for(&fixture.db_path);
        let gateway = gateway_with(Some(writer), fixture.db_path.clone());

        // Pausa primeiro para ter um estado distinto do snapshot.
        let paused = invoke(&gateway, "studio.agents.pause", json!({ "role": "tutor" })).await;
        assert!(paused.ok);

        let resumed = invoke(&gateway, "studio.agents.resume", json!({ "role": "tutor" })).await;
        assert!(resumed.ok, "{:?}", resumed.error);
        assert_eq!(
            resumed.output.clone().unwrap(),
            json!({
                "role": "tutor",
                "resumed": true,
                "allowed_tools": ["read_file"]
            })
        );
        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["allowed_tools"], json!(["read_file"]));
        assert_eq!(agent["autonomy_level"], "ask_approval");
        assert_eq!(agent["is_read_only"], false);
        assert_eq!(agent["version"], 2);

        // Undo do resume volta ao estado pausado.
        let outcome = gateway.perform_undo(&resumed.undo_id.expect("undo")).await;
        assert!(outcome.ok, "{:?}", outcome.error);
        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["allowed_tools"], json!([]));
        assert_eq!(agent["autonomy_level"], "read_only");
        assert_eq!(agent["is_read_only"], true);

        // Agente sem versões no histórico → erro literal do Node.
        let no_versions = invoke(
            &gateway,
            "studio.agents.resume",
            json!({ "role": "pesquisador" }),
        )
        .await;
        assert!(!no_versions.ok);
        assert_eq!(
            no_versions.error.as_deref(),
            Some("Sem versão para restaurar.")
        );
    }

    #[tokio::test]
    async fn rollback_restaura_snapshot_e_desfaz() {
        let fixture = seeded_db();
        let (writer, _lease) = writer_for(&fixture.db_path);
        let gateway = gateway_with(Some(writer), fixture.db_path.clone());

        let rolled = invoke(
            &gateway,
            "studio.agents.rollback",
            json!({ "role": "tutor", "version": 1 }),
        )
        .await;
        assert!(rolled.ok, "{:?}", rolled.error);
        assert_eq!(
            rolled.output.clone().unwrap(),
            json!({
                "role": "tutor",
                "restored_version": 1,
                "version": 3
            })
        );
        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["role"], "tutor");
        assert_eq!(agent["name"], "Tutor");
        assert_eq!(agent["proper_name"], "Tutor");
        assert_eq!(agent["mission"], "Ensinar");
        assert_eq!(agent["allowed_tools"], json!([]));
        assert_eq!(agent["autonomy_level"], "read_only");
        assert_eq!(agent["is_read_only"], true);
        assert_eq!(agent["category"], "educacao");
        assert_eq!(agent["is_custom"], false);
        assert_eq!(agent["version"], 3);
        assert_eq!(agent["updated_at"], NOW);
        // Rollback não registra nova versão no histórico (como no Node).
        let versions = load_versions(&fixture.db_path);
        let tutor = versions
            .as_array()
            .unwrap()
            .iter()
            .find(|pair| pair[0] == "tutor")
            .unwrap();
        assert_eq!(tutor[1].as_array().unwrap().len(), 2);

        let outcome = gateway.perform_undo(&rolled.undo_id.expect("undo")).await;
        assert!(outcome.ok, "{:?}", outcome.error);
        let agent = &load_agents(&fixture.db_path)[0];
        assert_eq!(agent["mission"], "Ensinar com clareza");
        assert_eq!(agent["allowed_tools"], json!(["read_file"]));
        assert_eq!(agent["autonomy_level"], "ask_approval");
        assert_eq!(agent["is_read_only"], false);
        assert_eq!(agent["version"], 2);
        assert_eq!(agent["updated_at"], "2023-11-14T00:00:00.000Z");

        // Sem `version`, restaura o topo do histórico.
        let top = invoke(
            &gateway,
            "studio.agents.rollback",
            json!({ "role": "tutor" }),
        )
        .await;
        assert!(top.ok, "{:?}", top.error);
        assert_eq!(top.output.unwrap()["restored_version"], 2);

        let missing_version = invoke(
            &gateway,
            "studio.agents.rollback",
            json!({ "role": "tutor", "version": 99 }),
        )
        .await;
        assert!(!missing_version.ok);
        assert_eq!(
            missing_version.error.as_deref(),
            Some("Versão não encontrada.")
        );

        let missing_agent = invoke(
            &gateway,
            "studio.agents.rollback",
            json!({ "role": "fantasma" }),
        )
        .await;
        assert!(!missing_agent.ok);
        assert_eq!(
            missing_agent.error.as_deref(),
            Some("Agente não encontrado.")
        );
    }

    #[tokio::test]
    async fn sem_writer_leituras_funcionam_e_escritas_falham() {
        let fixture = seeded_db();
        let gateway = gateway_with(None, fixture.db_path.clone());
        let before_agents = load_agents(&fixture.db_path);
        let before_versions = load_versions(&fixture.db_path);

        assert!(invoke(&gateway, "studio.agents.list", json!({})).await.ok);
        assert!(
            invoke(
                &gateway,
                "studio.agents.versions",
                json!({ "role": "tutor" })
            )
            .await
            .ok
        );

        for (capability, input) in [
            (
                "studio.agents.create",
                json!({
                    "role": "novo",
                    "name": "Novo",
                    "proper_name": "Novo",
                    "handle": "@novo"
                }),
            ),
            (
                "studio.agents.update_tools",
                json!({ "role": "tutor", "allowed_tools": ["read_file"] }),
            ),
            ("studio.agents.pause", json!({ "role": "tutor" })),
            ("studio.agents.resume", json!({ "role": "tutor" })),
            ("studio.agents.rollback", json!({ "role": "tutor" })),
        ] {
            let result = invoke(&gateway, capability, input).await;
            assert!(!result.ok, "{capability} deveria falhar sem writer");
            assert_eq!(result.status, ExecutionStatus::Failed, "{capability}");
            assert_eq!(
                result.error.as_deref(),
                Some(NO_WRITER_MESSAGE),
                "{capability}"
            );
        }

        assert_eq!(load_agents(&fixture.db_path), before_agents);
        assert_eq!(load_versions(&fixture.db_path), before_versions);
    }

    #[tokio::test]
    async fn sem_banco_respondem_erro_claro() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nao_existe.db");

        let read_only = gateway_with(None, missing.clone());
        for (capability, input) in [
            ("studio.agents.list", json!({})),
            ("studio.agents.versions", json!({ "role": "tutor" })),
        ] {
            let result = invoke(&read_only, capability, input).await;
            assert!(!result.ok, "{capability}");
            assert_eq!(result.status, ExecutionStatus::Failed, "{capability}");
            let error = result.error.unwrap_or_default();
            assert!(
                error.contains("Banco SQLite não encontrado em"),
                "{capability}: {error}"
            );
        }

        let (writer, _lease) = writer_for(&missing);
        let writable = gateway_with(Some(writer), missing.clone());
        let result = invoke(
            &writable,
            "studio.agents.create",
            json!({
                "role": "novo",
                "name": "Novo",
                "proper_name": "Novo",
                "handle": "@novo"
            }),
        )
        .await;
        assert!(!result.ok);
        let error = result.error.unwrap_or_default();
        assert!(error.contains("Banco SQLite não encontrado em"), "{error}");
        assert!(!missing.exists());
    }
}
