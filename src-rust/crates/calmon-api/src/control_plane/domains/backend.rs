//! Capacidades de Backend do Studio (ADR-017).
//!
//! Porte do namespace `studio.backend` de
//! `server/control-plane/capabilities/backendQa.ts`: `list_mocks`,
//! `create_mock`, `delete_mock`, `run_sql`, `execute_sql` e `explain_plan`.
//!
//! - `serverState.mockEndpoints` vive no namespace `mock_endpoints` de
//!   `app_state_snapshots`; leituras em conexão READ-ONLY, escritas sob o lease
//!   `studios` com `StudiosRepository::writable`.
//! - `run_sql`/`explain_plan` consultam o banco principal do cérebro numa
//!   conexão somente leitura (`query_only`), com as mesmas validações e a
//!   janela de 200 linhas do Node.
//! - `execute_sql` executa uma única instrução INSERT/UPDATE/DELETE no banco
//!   principal sob o lease `studios`; a aprovação humana é a política do
//!   gateway (`requiresApproval` no manifesto).

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use calmon_storage::{
    js_string, js_truthy, StorageError, StudiosRepository, MOCK_ENDPOINTS_NAMESPACE,
};
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::control_plane::gateway::{CapabilityContext, ToolGateway, UndoRegistration};
use crate::writer::{DomainWriteError, DomainWriter};

/// Mensagem padrão quando o domínio `studios` não tem escritor Rust ligado.
pub const NO_WRITER_MESSAGE: &str =
    "Escritor Rust de studios não configurado (CALMON_RUST_WRITES=studios).";

/// Limite de linhas devolvidas por `run_sql`/`explain_plan`.
pub const MAX_QUERY_ROWS: usize = 200;

/// Erro literal para SQL fora das instruções de leitura permitidas.
pub const ERR_READ_SQL_NOT_ALLOWED: &str =
    "Apenas SELECT/EXPLAIN/PRAGMA são permitidos nesta ferramenta.";
/// Erro literal para SQL fora das instruções de escrita permitidas.
pub const ERR_WRITE_SQL_NOT_ALLOWED: &str = "Apenas INSERT/UPDATE/DELETE são permitidos aqui.";
/// Erro literal quando há mais de uma instrução SQL.
pub const ERR_MULTIPLE_STATEMENTS: &str = "Múltiplas instruções não são permitidas.";
/// Erro literal do `explain_plan` quando o SQL não é um SELECT.
pub const ERR_SELECT_REQUIRED: &str = "Informe um SELECT.";
/// Erro literal quando o banco principal não está disponível.
pub const ERR_DATABASE_UNAVAILABLE: &str = "Banco local indisponível.";

/// Estado do domínio `studio.backend`: banco e escritor sob lease.
#[derive(Debug, Clone)]
pub struct BackendDomainState {
    /// Caminho do banco compartilhado (banco principal do cérebro).
    pub db_path: PathBuf,
    /// Escritor do domínio `studios`; `None` mantém leituras e nega escritas.
    pub writer: Option<Arc<DomainWriter>>,
}

impl BackendDomainState {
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
        other => format!("Falha ao consultar o domínio backend no SQLite: {other}"),
    }
}

fn is_missing_table(err: &StorageError) -> bool {
    matches!(err, StorageError::Rusqlite(inner) if inner.to_string().contains("no such table"))
}

/// Mensagem de erro do SQLite para SQL arbitrário (a mesma do driver do Node).
fn sql_error_message(err: StorageError) -> String {
    match err {
        StorageError::DatabaseMissing(_) => ERR_DATABASE_UNAVAILABLE.to_owned(),
        StorageError::Rusqlite(inner) => inner.to_string(),
        other => other.to_string(),
    }
}

/// Lê do SQLite em conexão READ-ONLY, fora do runtime assíncrono.
async fn read_with<T, F>(state: &BackendDomainState, op: F) -> Result<T, String>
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
    .map_err(|err| format!("Tarefa de leitura de backend falhou: {err}"))?
}

/// Executa a escrita sob o lease `studios` (sem escritor → erro claro).
async fn write_with<T, F>(state: &BackendDomainState, op: F) -> Result<T, String>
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
                return Err(ERR_DATABASE_UNAVAILABLE.to_owned());
            }
            let repo = StudiosRepository::writable(db_path).map_err(storage_message)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| format!("Tarefa de escrita de backend falhou: {err}"))?;
    match joined {
        Ok(value) => Ok(value),
        Err(DomainWriteError::Write(err)) => Err(err.into_api_error(domain).detail),
        Err(DomainWriteError::Domain(message)) => Err(message),
    }
}

/// Carrega `mock_endpoints` do snapshot; namespace/tabela ausente vira `[]`.
fn load_mocks(repo: &StudiosRepository) -> Result<Vec<Value>, String> {
    match repo.load_snapshot(MOCK_ENDPOINTS_NAMESPACE) {
        Ok(Some(Value::Array(items))) => Ok(items),
        Ok(_) => Ok(Vec::new()),
        Err(err) if is_missing_table(&err) => Ok(Vec::new()),
        Err(err) => Err(storage_message(err)),
    }
}

fn save_mocks(repo: &StudiosRepository, mocks: &[Value], now: &str) -> Result<(), String> {
    repo.save_snapshot(MOCK_ENDPOINTS_NAMESPACE, &Value::Array(mocks.to_vec()), now)
        .map_err(storage_message)
}

fn read_sql_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"(?i)^(select|explain|pragma)\b").expect("regex de SQL de leitura")
    })
}

fn select_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"(?i)^select\b").expect("regex de SELECT"))
}

fn write_sql_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"(?i)^(insert|update|delete)\b").expect("regex de SQL de escrita")
    })
}

fn multiple_statements_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r";\s*\S").expect("regex de múltiplas instruções"))
}

fn sql_field(input: &Value) -> String {
    match input.get("sql") {
        Some(Value::Null) | None => String::new(),
        Some(value) => js_string(value),
    }
}

fn validate_read_sql(sql: &str) -> Result<String, String> {
    let trimmed = sql.trim();
    if !read_sql_regex().is_match(trimmed) {
        return Err(ERR_READ_SQL_NOT_ALLOWED.to_owned());
    }
    if multiple_statements_regex().is_match(trimmed) {
        return Err(ERR_MULTIPLE_STATEMENTS.to_owned());
    }
    Ok(trimmed.to_owned())
}

/// Executa um SQL já validado em conexão somente leitura no banco principal,
/// devolvendo `{rows, row_count, truncated}` com a janela de 200 linhas.
async fn run_read_only_sql(db_path: PathBuf, sql: String) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || -> Result<Value, String> {
        if !db_path.is_file() {
            return Err(ERR_DATABASE_UNAVAILABLE.to_owned());
        }
        let repo = StudiosRepository::read_only(&db_path).map_err(sql_error_message)?;
        let result = repo
            .run_query(&sql, usize::MAX)
            .map_err(sql_error_message)?;
        let total = result.rows.len();
        let truncated = total > MAX_QUERY_ROWS;
        let rows: Vec<Value> = result.rows.into_iter().take(MAX_QUERY_ROWS).collect();
        Ok(json!({
            "rows": rows,
            "row_count": total,
            "truncated": truncated,
        }))
    })
    .await
    .map_err(|err| format!("Tarefa de consulta SQL falhou: {err}"))?
}

/// Registra os seis handlers do namespace `studio.backend` no gateway.
pub fn register(gateway: &mut ToolGateway, state: BackendDomainState) -> BackendDomainState {
    let s = state.clone();
    gateway.register_handler(
        "studio.backend.list_mocks",
        Arc::new(move |_input, _ctx| {
            let s = s.clone();
            Box::pin(async move { list_mocks(&s).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.backend.create_mock",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { create_mock(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.backend.delete_mock",
        Arc::new(move |input, ctx| {
            let s = s.clone();
            Box::pin(async move { delete_mock(&s, &ctx, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.backend.run_sql",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { run_sql(&s, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.backend.explain_plan",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { explain_plan(&s, &input).await })
        }),
    );

    let s = state.clone();
    gateway.register_handler(
        "studio.backend.execute_sql",
        Arc::new(move |input, _ctx| {
            let s = s.clone();
            Box::pin(async move { execute_sql(&s, &input).await })
        }),
    );

    state
}

/// `studio.backend.list_mocks`.
async fn list_mocks(state: &BackendDomainState) -> Result<Value, String> {
    let endpoints = read_with(state, load_mocks).await?;
    Ok(json!({ "endpoints": endpoints }))
}

/// `studio.backend.create_mock`.
async fn create_mock(
    state: &BackendDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let name = input.get("name").map(js_string).unwrap_or_default();
    let method = match input.get("method") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "GET".to_owned(),
    };
    let path = input.get("path").map(js_string).unwrap_or_default();
    let status_code = match input.get("status_code") {
        Some(value) if js_truthy(value) => value.clone(),
        _ => json!(200),
    };
    let latency_ms = match input.get("latency_ms") {
        Some(value) if js_truthy(value) => value.clone(),
        _ => json!(45),
    };
    let response_body = match input.get("response_body") {
        None | Some(Value::Null) => json!({ "status": "ok" }),
        Some(value) => value.clone(),
    };
    let now = ctx.now_iso();
    let id = ctx.ids.make_id("mock", ctx.now_ms(), 3);
    let mut record = Map::new();
    record.insert("id".to_owned(), Value::String(id.clone()));
    record.insert("name".to_owned(), Value::String(name.clone()));
    record.insert("method".to_owned(), Value::String(method));
    record.insert("path".to_owned(), Value::String(path));
    record.insert("status_code".to_owned(), status_code);
    record.insert("latency_ms".to_owned(), latency_ms);
    record.insert("response_body".to_owned(), response_body);
    record.insert("enabled".to_owned(), Value::Bool(true));
    record.insert("created_at".to_owned(), Value::String(now.clone()));
    let record = Value::Object(record);

    let record_for_write = record.clone();
    write_with(state, move |repo| {
        let mut mocks = load_mocks(repo)?;
        mocks.push(record_for_write.clone());
        save_mocks(repo, &mocks, &now)
    })
    .await?;

    let undo_state = state.clone();
    let undo_id = id.clone();
    let undo_now = ctx.now_iso();
    ctx.register_undo(UndoRegistration::new(
        format!("Excluir mock {name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_id = undo_id.clone();
            let undo_now = undo_now.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut mocks = load_mocks(repo)?;
                    mocks.retain(|item| {
                        item.get("id").and_then(Value::as_str) != Some(undo_id.as_str())
                    });
                    save_mocks(repo, &mocks, &undo_now)
                })
                .await
            })
        }),
    ));

    Ok(json!({ "endpoint": record }))
}

/// `studio.backend.delete_mock`.
async fn delete_mock(
    state: &BackendDomainState,
    ctx: &CapabilityContext,
    input: &Value,
) -> Result<Value, String> {
    let id = input.get("id").map(js_string).unwrap_or_default();
    let id_for_write = id.clone();
    let now = ctx.now_iso();
    let (record, position) = write_with(state, move |repo| {
        let mut mocks = load_mocks(repo)?;
        let Some(position) = mocks
            .iter()
            .position(|item| item.get("id").and_then(Value::as_str) == Some(id_for_write.as_str()))
        else {
            return Err("Mock não encontrado.".to_owned());
        };
        let record = mocks[position].clone();
        mocks.retain(|item| item.get("id").and_then(Value::as_str) != Some(id_for_write.as_str()));
        save_mocks(repo, &mocks, &now)?;
        Ok((record, position))
    })
    .await?;

    let mock_name = record.get("name").map(js_string).unwrap_or_default();
    let undo_state = state.clone();
    let undo_record = record.clone();
    let undo_now = ctx.now_iso();
    ctx.register_undo(UndoRegistration::new(
        format!("Restaurar mock {mock_name}"),
        Box::new(move || {
            let undo_state = undo_state.clone();
            let undo_record = undo_record.clone();
            let undo_now = undo_now.clone();
            Box::pin(async move {
                write_with(&undo_state, move |repo| {
                    let mut mocks = load_mocks(repo)?;
                    let index = position.min(mocks.len());
                    mocks.insert(index, undo_record.clone());
                    save_mocks(repo, &mocks, &undo_now)
                })
                .await
            })
        }),
    ));

    Ok(json!({ "deleted": true, "id": id }))
}

/// `studio.backend.run_sql`.
async fn run_sql(state: &BackendDomainState, input: &Value) -> Result<Value, String> {
    let sql = sql_field(input);
    let validated = validate_read_sql(&sql)?;
    run_read_only_sql(state.db_path.clone(), validated).await
}

/// `studio.backend.explain_plan`.
async fn explain_plan(state: &BackendDomainState, input: &Value) -> Result<Value, String> {
    let sql = sql_field(input);
    let trimmed = sql.trim();
    if !select_regex().is_match(trimmed) {
        return Err(ERR_SELECT_REQUIRED.to_owned());
    }
    let explained = format!("EXPLAIN QUERY PLAN {trimmed}");
    let validated = validate_read_sql(&explained)?;
    run_read_only_sql(state.db_path.clone(), validated).await
}

/// `studio.backend.execute_sql`.
async fn execute_sql(state: &BackendDomainState, input: &Value) -> Result<Value, String> {
    let sql = sql_field(input);
    let trimmed = sql.trim();
    if !write_sql_regex().is_match(trimmed) {
        return Err(ERR_WRITE_SQL_NOT_ALLOWED.to_owned());
    }
    if multiple_statements_regex().is_match(trimmed) {
        return Err(ERR_MULTIPLE_STATEMENTS.to_owned());
    }
    let sql = trimmed.to_owned();
    let changes = write_with(state, move |repo| {
        repo.connection()
            .execute(&sql, [])
            .map(|changes| changes as i64)
            .map_err(|err| err.to_string())
    })
    .await?;
    Ok(json!({ "changes": changes }))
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
        db.execute_batch(
            "CREATE TABLE notas (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                texto TEXT NOT NULL
            );",
        );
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

    fn gateway_with(db_path: &Path, writer: Option<Arc<DomainWriter>>) -> Arc<ToolGateway> {
        let mut gateway = new_gateway();
        register(
            &mut gateway,
            BackendDomainState::new(db_path.to_path_buf(), writer),
        );
        Arc::new(gateway)
    }

    fn stored_mocks(db_path: &Path) -> Vec<Value> {
        let repo = StudiosRepository::read_only(db_path).unwrap();
        match repo.load_snapshot(MOCK_ENDPOINTS_NAMESPACE).unwrap() {
            Some(Value::Array(items)) => items,
            _ => Vec::new(),
        }
    }

    #[tokio::test]
    async fn mocks_criar_listar_excluir_e_desfazer() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));

        let empty = invoke_auto(&gateway, "studio.backend.list_mocks", json!({})).await;
        assert!(empty.ok, "{:?}", empty.error);
        assert_eq!(empty.output.unwrap(), json!({ "endpoints": [] }));

        let first = invoke_auto(
            &gateway,
            "studio.backend.create_mock",
            json!({ "name": "Usuários", "path": "/api/users" }),
        )
        .await;
        assert_eq!(first.status, ExecutionStatus::Executed, "{:?}", first.error);
        assert!(first.ok);
        let first_output = first.output.clone().unwrap();
        let first_endpoint = first_output["endpoint"].clone();
        let first_id = first_endpoint["id"].as_str().unwrap().to_owned();
        assert!(first_id.starts_with("mock_"), "{first_id}");
        assert_eq!(first_endpoint["name"], "Usuários");
        assert_eq!(first_endpoint["method"], "GET");
        assert_eq!(first_endpoint["path"], "/api/users");
        assert_eq!(first_endpoint["status_code"], 200);
        assert_eq!(first_endpoint["latency_ms"], 45);
        assert_eq!(first_endpoint["response_body"], json!({ "status": "ok" }));
        assert_eq!(first_endpoint["enabled"], true);
        assert_eq!(first_endpoint["created_at"], T0_ISO);

        // Push no fim, sem normalizar caminho, sem remover duplicados.
        let second = invoke_auto(
            &gateway,
            "studio.backend.create_mock",
            json!({
                "name": "Pedido",
                "method": "POST",
                "path": "api/orders",
                "status_code": 201,
                "latency_ms": 0,
                "response_body": null
            }),
        )
        .await;
        assert!(second.ok, "{:?}", second.error);
        let second_endpoint = second.output.clone().unwrap()["endpoint"].clone();
        let second_id = second_endpoint["id"].as_str().unwrap().to_owned();
        assert_eq!(second_endpoint["method"], "POST");
        assert_eq!(second_endpoint["path"], "api/orders");
        assert_eq!(second_endpoint["status_code"], 201);
        // `latency_ms || 45` do Node: 0 vira 45.
        assert_eq!(second_endpoint["latency_ms"], 45);
        assert_eq!(second_endpoint["response_body"], json!({ "status": "ok" }));

        let third = invoke_auto(
            &gateway,
            "studio.backend.create_mock",
            json!({
                "name": "Sem body",
                "method": "GET",
                "path": "/api/users",
                "response_body": { "ok": true }
            }),
        )
        .await;
        assert!(third.ok, "{:?}", third.error);
        let third_id = third.output.unwrap()["endpoint"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let listed = invoke_auto(&gateway, "studio.backend.list_mocks", json!({})).await;
        let endpoints = listed.output.unwrap()["endpoints"]
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(endpoints.len(), 3);
        assert_eq!(endpoints[0]["id"], first_id);
        assert_eq!(endpoints[1]["id"], second_id);
        assert_eq!(endpoints[2]["id"], third_id);

        // Undo do create remove só o id criado.
        let undo_create = gateway
            .perform_undo(&third.undo_id.expect("undo do create"))
            .await;
        assert!(undo_create.ok, "{:?}", undo_create.error);
        assert_eq!(stored_mocks(f.db.path()).len(), 2);

        // Excluir o primeiro (posição 0) e desfazer restaura na posição original.
        let deleted = invoke_auto(
            &gateway,
            "studio.backend.delete_mock",
            json!({ "id": first_id }),
        )
        .await;
        assert!(deleted.ok, "{:?}", deleted.error);
        assert_eq!(
            deleted.output.clone().unwrap(),
            json!({ "deleted": true, "id": first_id })
        );
        let endpoints = stored_mocks(f.db.path());
        assert_eq!(endpoints.len(), 1);
        assert_eq!(endpoints[0]["id"], second_id);

        let undo_delete = gateway
            .perform_undo(&deleted.undo_id.expect("undo do delete"))
            .await;
        assert!(undo_delete.ok, "{:?}", undo_delete.error);
        let endpoints = stored_mocks(f.db.path());
        assert_eq!(endpoints.len(), 2);
        assert_eq!(endpoints[0]["id"], first_id);
        assert_eq!(endpoints[1]["id"], second_id);

        // Excluir o segundo e restaurar na posição 1.
        let deleted_second = invoke_auto(
            &gateway,
            "studio.backend.delete_mock",
            json!({ "id": second_id }),
        )
        .await;
        assert!(deleted_second.ok);
        let no_writer_gateway = gateway_with(f.db.path(), None);
        let missing = invoke_auto(
            &no_writer_gateway,
            "studio.backend.delete_mock",
            json!({ "id": "mock_inexistente" }),
        )
        .await;
        assert!(!missing.ok);
        assert_eq!(missing.error.as_deref(), Some(NO_WRITER_MESSAGE));

        let undo_second = gateway
            .perform_undo(&deleted_second.undo_id.expect("undo do delete"))
            .await;
        assert!(undo_second.ok, "{:?}", undo_second.error);
        let endpoints = stored_mocks(f.db.path());
        assert_eq!(endpoints[0]["id"], first_id);
        assert_eq!(endpoints[1]["id"], second_id);
    }

    #[tokio::test]
    async fn delete_mock_inexistente_falha_com_mensagem_do_node() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));
        let missing = invoke_auto(
            &gateway,
            "studio.backend.delete_mock",
            json!({ "id": "mock_fantasma" }),
        )
        .await;
        assert!(!missing.ok);
        assert_eq!(missing.status, ExecutionStatus::Failed);
        assert_eq!(missing.error.as_deref(), Some("Mock não encontrado."));
    }

    #[tokio::test]
    async fn run_sql_le_e_limita_em_200_linhas() {
        let f = fixture();
        // 250 linhas para exercitar `truncated`.
        for index in 0..250 {
            f.db.execute_batch(&format!(
                "INSERT INTO notas (texto) VALUES ('linha {index}');"
            ));
        }
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));

        let all = invoke_auto(
            &gateway,
            "studio.backend.run_sql",
            json!({ "sql": "  SELECT id, texto FROM notas ORDER BY id  " }),
        )
        .await;
        assert!(all.ok, "{:?}", all.error);
        let output = all.output.unwrap();
        let rows = output["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 200);
        assert_eq!(output["row_count"], 250);
        assert_eq!(output["truncated"], true);
        assert_eq!(rows[0]["id"], 1);
        assert_eq!(rows[0]["texto"], "linha 0");
        assert_eq!(rows[199]["id"], 200);

        let limited = invoke_auto(
            &gateway,
            "studio.backend.run_sql",
            json!({ "sql": "SELECT texto FROM notas WHERE id = 3" }),
        )
        .await;
        assert!(limited.ok, "{:?}", limited.error);
        assert_eq!(
            limited.output.unwrap(),
            json!({
                "rows": [{ "texto": "linha 2" }],
                "row_count": 1,
                "truncated": false,
            })
        );

        let pragma = invoke_auto(
            &gateway,
            "studio.backend.run_sql",
            json!({ "sql": "PRAGMA table_info(notas)" }),
        )
        .await;
        assert!(pragma.ok, "{:?}", pragma.error);
        assert_eq!(pragma.output.unwrap()["row_count"], 2);
    }

    #[tokio::test]
    async fn run_sql_rejeita_escrita_multiplas_e_sql_invalido() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));

        let write = invoke_auto(
            &gateway,
            "studio.backend.run_sql",
            json!({ "sql": "DELETE FROM notas" }),
        )
        .await;
        assert!(!write.ok);
        assert_eq!(write.status, ExecutionStatus::Failed);
        assert_eq!(
            write.error.as_deref(),
            Some("Apenas SELECT/EXPLAIN/PRAGMA são permitidos nesta ferramenta.")
        );

        let multiple = invoke_auto(
            &gateway,
            "studio.backend.run_sql",
            json!({ "sql": "SELECT 1; SELECT 2" }),
        )
        .await;
        assert!(!multiple.ok);
        assert_eq!(
            multiple.error.as_deref(),
            Some("Múltiplas instruções não são permitidas.")
        );

        let invalid = invoke_auto(
            &gateway,
            "studio.backend.run_sql",
            json!({ "sql": "SELECT * FROM tabela_que_nao_existe" }),
        )
        .await;
        assert!(!invalid.ok);
        assert_eq!(invalid.status, ExecutionStatus::Failed);
        let error = invalid.error.unwrap_or_default();
        assert!(
            error.contains("no such table"),
            "erro do SQLite esperado, veio: {error}"
        );
    }

    #[tokio::test]
    async fn explain_plan_exige_select_e_devolve_plano() {
        let f = fixture();
        f.db.execute_batch("INSERT INTO notas (texto) VALUES ('a');");
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));

        let not_select = invoke_auto(
            &gateway,
            "studio.backend.explain_plan",
            json!({ "sql": "PRAGMA table_info(notas)" }),
        )
        .await;
        assert!(!not_select.ok);
        assert_eq!(not_select.error.as_deref(), Some("Informe um SELECT."));

        let explained = invoke_auto(
            &gateway,
            "studio.backend.explain_plan",
            json!({ "sql": "SELECT * FROM notas WHERE id = 1" }),
        )
        .await;
        assert!(explained.ok, "{:?}", explained.error);
        let output = explained.output.unwrap();
        assert_eq!(
            output["row_count"],
            output["rows"].as_array().unwrap().len()
        );
        assert_eq!(output["truncated"], false);
        assert!(output["rows"][0].get("detail").is_some());

        let multiple = invoke_auto(
            &gateway,
            "studio.backend.explain_plan",
            json!({ "sql": "SELECT 1; SELECT 2" }),
        )
        .await;
        assert!(!multiple.ok);
        assert_eq!(
            multiple.error.as_deref(),
            Some("Múltiplas instruções não são permitidas.")
        );
    }

    #[tokio::test]
    async fn execute_sql_insere_atualiza_apaga_e_valida() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), Some(f.writer.clone()));

        let inserted = invoke_auto(
            &gateway,
            "studio.backend.execute_sql",
            json!({ "sql": "INSERT INTO notas (texto) VALUES ('alpha'), ('beta')" }),
        )
        .await;
        assert_eq!(
            inserted.status,
            ExecutionStatus::Executed,
            "{:?}",
            inserted.error
        );
        assert!(inserted.ok);
        assert_eq!(inserted.output.unwrap(), json!({ "changes": 2 }));

        let updated = invoke_auto(
            &gateway,
            "studio.backend.execute_sql",
            json!({ "sql": "UPDATE notas SET texto = 'beta2' WHERE texto = 'beta'" }),
        )
        .await;
        assert!(updated.ok, "{:?}", updated.error);
        assert_eq!(updated.output.unwrap(), json!({ "changes": 1 }));

        let deleted = invoke_auto(
            &gateway,
            "studio.backend.execute_sql",
            json!({ "sql": "DELETE FROM notas WHERE texto = 'alpha'" }),
        )
        .await;
        assert!(deleted.ok, "{:?}", deleted.error);
        assert_eq!(deleted.output.unwrap(), json!({ "changes": 1 }));

        let rows = invoke_auto(
            &gateway,
            "studio.backend.run_sql",
            json!({ "sql": "SELECT texto FROM notas" }),
        )
        .await;
        assert_eq!(rows.output.unwrap()["rows"][0]["texto"], "beta2");

        let read_only = invoke_auto(
            &gateway,
            "studio.backend.execute_sql",
            json!({ "sql": "SELECT * FROM notas" }),
        )
        .await;
        assert!(!read_only.ok);
        assert_eq!(
            read_only.error.as_deref(),
            Some("Apenas INSERT/UPDATE/DELETE são permitidos aqui.")
        );

        let multiple = invoke_auto(
            &gateway,
            "studio.backend.execute_sql",
            json!({ "sql": "DELETE FROM notas; DELETE FROM notas" }),
        )
        .await;
        assert!(!multiple.ok);
        assert_eq!(
            multiple.error.as_deref(),
            Some("Múltiplas instruções não são permitidas.")
        );

        let invalid = invoke_auto(
            &gateway,
            "studio.backend.execute_sql",
            json!({ "sql": "INSERT INTO tabela_inexistente (x) VALUES (1)" }),
        )
        .await;
        assert!(!invalid.ok);
        assert!(invalid.error.unwrap_or_default().contains("no such table"));
    }

    #[tokio::test]
    async fn escritas_sem_writer_falham_com_mensagem_clara() {
        let f = fixture();
        let gateway = gateway_with(f.db.path(), None);
        for (capability, input) in [
            (
                "studio.backend.create_mock",
                json!({ "name": "x", "path": "/x" }),
            ),
            ("studio.backend.delete_mock", json!({ "id": "mock_x" })),
            (
                "studio.backend.execute_sql",
                json!({ "sql": "INSERT INTO notas (texto) VALUES ('x')" }),
            ),
        ] {
            let result = invoke_auto(&gateway, capability, input).await;
            assert!(!result.ok, "{capability}");
            assert_eq!(result.error.as_deref(), Some(NO_WRITER_MESSAGE));
        }
    }
}
