//! Repositório do domínio `studios` (Fase 4, Lote L; Fase 5 para escritas).
//!
//! Espelha o caminho Node:
//! - `server/routes/studiosRouter.ts` (coding tools/mensagens, mock server,
//!   approvals, SQL playground, quality/design studio e apps);
//! - `server/brain/repos/chatRepo.ts` (`appendCodingMessage`,
//!   `listCodingMessages`, `clearCodingMessages`);
//! - `server/brain/repos/workspaceMcpRepo.ts` (`listMcpServers`);
//! - `server/brain/repos/maintenanceRepo.ts` (`app_state_snapshots`).
//!
//! O runtime é READ-ONLY por padrão; as operações de escrita só existem com a
//! conexão gravável aberta sob lease pelo `calmon-api` (mesmo protocolo do
//! ADR-008 usado pelos outros domínios).

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{Map, Value};

use crate::workflows::{js_slice, js_string, js_truthy};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// `maintenanceRepo.ts` — namespace do mock server.
pub const MOCK_ENDPOINTS_NAMESPACE: &str = "mock_endpoints";
/// `maintenanceRepo.ts` — namespace das aprovações em memória do Node.
pub const APPROVALS_NAMESPACE: &str = "approvals";

/// `chatRepo.ts:780-795`.
pub const LIST_CODING_MESSAGES_SQL: &str = "SELECT * FROM coding_session_messages \
     WHERE session_id = ? ORDER BY id ASC LIMIT 200";

/// `chatRepo.ts:752-756`.
pub const INSERT_CODING_MESSAGE_SQL: &str = "INSERT INTO coding_session_messages \
     (session_id, project_id, role, content, tool_calls_json, tool_call_id, tool_name, created_at) \
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)";

/// `chatRepo.ts:799`.
pub const DELETE_CODING_MESSAGES_SQL: &str =
    "DELETE FROM coding_session_messages WHERE session_id = ?";

/// `workspaceMcpRepo.ts:373`.
pub const LIST_MCP_SERVERS_SQL: &str =
    "SELECT * FROM mcp_servers ORDER BY is_builtin DESC, created_at ASC";

/// `maintenanceRepo.ts:31-38`.
pub const SAVE_SNAPSHOT_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?, ?, ?) \
     ON CONFLICT(namespace) DO UPDATE SET \
       payload_json = excluded.payload_json, updated_at = excluded.updated_at";

/// `maintenanceRepo.ts:44`.
pub const LOAD_SNAPSHOT_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?";

/// Entrada de `appendCodingMessage` (`studiosRouter.ts:131-140`).
#[derive(Debug, Clone, PartialEq)]
pub struct CodingMessageInput {
    pub session_id: String,
    pub project_id: Option<String>,
    pub role: String,
    pub content: String,
    pub tool_calls: Option<Value>,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
}

/// Repositório do domínio `studios` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct StudiosRepository {
    conn: Connection,
}

impl StudiosRepository {
    /// Abre em modo READ-ONLY (runtime de produção), como o [`crate::ReadOnlyDb`].
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita: teste/equivalência (`test-writable`) ou runtime com
    /// lease (`writer`, habilitado pelo calmon-api).
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    /// Conexão subjacente (teste/equivalência).
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    // ---------------------------------------------------------------- leitura

    /// `listCodingMessages(sessionId)`: mesma projeção e ordem do Node.
    pub fn list_coding_messages(&self, session_id: &str) -> Result<Vec<Value>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_CODING_MESSAGES_SQL)?;
        let mut rows = stmt.query([session_id])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut message = Map::new();
            message.insert("id".to_owned(), Value::from(row.get::<_, i64>(0)?));
            message.insert(
                "session_id".to_owned(),
                Value::from(row.get::<_, String>(1)?),
            );
            message.insert(
                "project_id".to_owned(),
                opt_text(row.get::<_, Option<String>>(2)?),
            );
            message.insert("role".to_owned(), Value::from(row.get::<_, String>(3)?));
            message.insert("content".to_owned(), Value::from(row.get::<_, String>(4)?));
            // `row.tool_calls_json ? safeJsonParse(..., undefined) : undefined`:
            // inválido/ausente OMITE a chave (JSON.stringify descarta undefined).
            if let Some(raw) = row.get::<_, Option<String>>(5)? {
                if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                    message.insert("tool_calls".to_owned(), parsed);
                }
            }
            message.insert(
                "tool_call_id".to_owned(),
                opt_text(row.get::<_, Option<String>>(6)?),
            );
            message.insert(
                "tool_name".to_owned(),
                opt_text(row.get::<_, Option<String>>(7)?),
            );
            message.insert(
                "created_at".to_owned(),
                Value::from(row.get::<_, String>(8)?),
            );
            out.push(Value::Object(message));
        }
        Ok(out)
    }

    /// `listMcpServers()` + `rowToMcpServer` (mesma ordem de campos).
    pub fn list_mcp_servers(&self) -> Result<Vec<Value>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_MCP_SERVERS_SQL)?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let transport: String = row.get("transport")?;
            let status: String = row.get("status")?;
            let tools_json: String = row.get("tools_json")?;
            let tools = serde_json::from_str::<Value>(&tools_json)
                .unwrap_or_else(|_| Value::Array(Vec::new()));
            let mut server = Map::new();
            server.insert("id".to_owned(), Value::from(row.get::<_, String>("id")?));
            server.insert(
                "name".to_owned(),
                Value::from(row.get::<_, String>("name")?),
            );
            server.insert(
                "transport".to_owned(),
                Value::from(if transport == "http" { "http" } else { "stdio" }),
            );
            server.insert(
                "endpoint".to_owned(),
                Value::from(row.get::<_, String>("endpoint")?),
            );
            server.insert(
                "description".to_owned(),
                Value::from(row.get::<_, String>("description")?),
            );
            server.insert(
                "is_approved".to_owned(),
                Value::Bool(row.get::<_, i64>("is_approved")? != 0),
            );
            server.insert(
                "is_builtin".to_owned(),
                Value::Bool(row.get::<_, i64>("is_builtin")? != 0),
            );
            server.insert(
                "status".to_owned(),
                Value::from(if status == "online" || status == "error" {
                    status.as_str()
                } else {
                    "standby"
                }),
            );
            server.insert("tools".to_owned(), tools);
            server.insert(
                "last_checked_at".to_owned(),
                opt_text(row.get::<_, Option<String>>("last_checked_at")?),
            );
            server.insert(
                "created_at".to_owned(),
                Value::from(row.get::<_, String>("created_at")?),
            );
            server.insert(
                "updated_at".to_owned(),
                Value::from(row.get::<_, String>("updated_at")?),
            );
            out.push(Value::Object(server));
        }
        Ok(out)
    }

    /// `loadStateNamespace(namespace)`: JSON parseado ou `None` (vazio/inválido).
    pub fn load_snapshot(&self, namespace: &str) -> Result<Option<Value>, StorageError> {
        let raw: Option<String> = self
            .conn
            .query_row(LOAD_SNAPSHOT_SQL, [namespace], |row| row.get(0))
            .optional()?;
        match raw {
            None => Ok(None),
            Some(raw) if raw.is_empty() => Ok(None),
            Some(raw) => Ok(serde_json::from_str(&raw).ok()),
        }
    }

    /// `new Date().toISOString()` pelo próprio SQLite (formato de `nowIso()`).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    // ---------------------------------------------------------------- escrita

    /// `appendCodingMessage(input)` (slices UTF-16 como o `String.slice` do JS).
    pub fn append_coding_message(
        &self,
        input: &CodingMessageInput,
        now: &str,
    ) -> Result<Value, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let tool_calls_json = input
            .tool_calls
            .as_ref()
            .filter(|value| js_truthy(value))
            .map(serde_json::to_string)
            .transpose()?;
        self.conn
            .prepare_cached(INSERT_CODING_MESSAGE_SQL)?
            .execute(params![
                js_slice(&input.session_id, 128),
                input
                    .project_id
                    .as_deref()
                    .map(|value| js_slice(value, 128)),
                js_slice(&input.role, 32),
                js_slice(&input.content, 32_000),
                tool_calls_json,
                input
                    .tool_call_id
                    .as_deref()
                    .map(|value| js_slice(value, 128)),
                input.tool_name.as_deref().map(|value| js_slice(value, 128)),
                now
            ])?;
        let id = self.conn.last_insert_rowid();
        tx.commit()?;

        // A resposta do Express usa os valores ORIGINAIS (sem slice) e
        // `|| null` nos opcionais.
        let mut message = Map::new();
        message.insert(
            "id".to_owned(),
            Value::from(if id != 0 { id } else { now_millis() as i64 }),
        );
        message.insert(
            "session_id".to_owned(),
            Value::from(input.session_id.clone()),
        );
        message.insert("project_id".to_owned(), opt_owned(input.project_id.clone()));
        message.insert("role".to_owned(), Value::from(input.role.clone()));
        message.insert("content".to_owned(), Value::from(input.content.clone()));
        if let Some(tool_calls) = &input.tool_calls {
            message.insert("tool_calls".to_owned(), tool_calls.clone());
        }
        message.insert(
            "tool_call_id".to_owned(),
            opt_owned(input.tool_call_id.clone()),
        );
        message.insert("tool_name".to_owned(), opt_owned(input.tool_name.clone()));
        message.insert("created_at".to_owned(), Value::from(now.to_owned()));
        Ok(Value::Object(message))
    }

    /// `clearCodingMessages(sessionId)` → número de linhas apagadas.
    pub fn clear_coding_messages(&self, session_id: &str) -> Result<u64, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let changes = self
            .conn
            .prepare_cached(DELETE_CODING_MESSAGES_SQL)?
            .execute([session_id])?;
        tx.commit()?;
        Ok(changes as u64)
    }

    /// `POST /mock-server/endpoints`: cria o registro, remove o existente de
    /// mesmo método+caminho, persiste o namespace e devolve o registro (201).
    pub fn create_mock_endpoint(&self, body: &Value, now: &str) -> Result<Value, StorageError> {
        let raw_path = string_or(body.get("path"), "/api/mock").trim().to_owned();
        let normalized_path = if raw_path.starts_with('/') {
            raw_path
        } else {
            format!("/{raw_path}")
        };
        let id = format!("mock_{}", self.random_hex(4)?);
        let name = string_or(body.get("name"), "Endpoint Simulado")
            .trim()
            .to_owned();
        let method = string_or(body.get("method"), "GET").to_uppercase();
        let status_code = clamp_number(body.get("status_code"), 100.0, 599.0, 200.0);
        let latency_ms = clamp_number(body.get("latency_ms"), 0.0, 5_000.0, 0.0);
        let response_body = match body.get("response_body") {
            Some(value) if !value.is_null() => value.clone(),
            _ => serde_json::json!({ "status": "ok" }),
        };
        let enabled = body.get("enabled") != Some(&Value::Bool(false));

        let mut record = Map::new();
        record.insert("id".to_owned(), Value::from(id.clone()));
        record.insert("name".to_owned(), Value::from(name));
        record.insert("method".to_owned(), Value::from(method.clone()));
        record.insert("path".to_owned(), Value::from(normalized_path.clone()));
        record.insert("status_code".to_owned(), js_number_value(status_code));
        record.insert("latency_ms".to_owned(), js_number_value(latency_ms));
        record.insert("response_body".to_owned(), response_body);
        record.insert("enabled".to_owned(), Value::Bool(enabled));
        record.insert("created_at".to_owned(), Value::from(now.to_owned()));
        let record = Value::Object(record);

        let tx = ImmediateTx::begin(&self.conn)?;
        let mut endpoints = self.snapshot_array(MOCK_ENDPOINTS_NAMESPACE)?;
        endpoints.retain(|entry| {
            !(entry.get("method") == Some(&Value::from(method.clone()))
                && entry.get("path") == Some(&Value::from(normalized_path.clone())))
        });
        endpoints.insert(0, record.clone());
        self.save_snapshot(MOCK_ENDPOINTS_NAMESPACE, &Value::Array(endpoints), now)?;
        tx.commit()?;
        Ok(record)
    }

    /// `DELETE /mock-server/endpoints/:id`: filtra e persiste (sempre).
    pub fn delete_mock_endpoint(&self, id: &str, now: &str) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut endpoints = self.snapshot_array(MOCK_ENDPOINTS_NAMESPACE)?;
        endpoints.retain(|entry| entry.get("id") != Some(&Value::String(id.to_owned())));
        self.save_snapshot(MOCK_ENDPOINTS_NAMESPACE, &Value::Array(endpoints), now)?;
        tx.commit()
    }

    /// `POST /coding/approvals/:id/decide`: atualiza `status` do item e persiste
    /// sólo quando encontrado (`a.id === params.id`, igualdade estrita de string).
    /// Devolve se persistiu.
    pub fn decide_approval(&self, id: &str, action: &str, now: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut approvals = self.snapshot_array(APPROVALS_NAMESPACE)?;
        let mut found = false;
        for entry in &mut approvals {
            if entry.get("id") == Some(&Value::String(id.to_owned())) {
                if let Some(object) = entry.as_object_mut() {
                    object.insert("status".to_owned(), Value::from(action));
                }
                found = true;
                break;
            }
        }
        if found {
            self.save_snapshot(APPROVALS_NAMESPACE, &Value::Array(approvals), now)?;
        }
        tx.commit()?;
        Ok(found)
    }

    /// `saveStateNamespace(namespace, payload)`.
    pub fn save_snapshot(
        &self,
        namespace: &str,
        payload: &Value,
        now: &str,
    ) -> Result<(), StorageError> {
        let raw = serde_json::to_string(payload)?;
        self.conn
            .prepare_cached(SAVE_SNAPSHOT_SQL)?
            .execute(params![namespace, raw, now])?;
        Ok(())
    }

    fn snapshot_array(&self, namespace: &str) -> Result<Vec<Value>, StorageError> {
        match self.load_snapshot(namespace)? {
            Some(Value::Array(items)) => Ok(items),
            _ => Ok(Vec::new()),
        }
    }

    /// Hex aleatório do próprio SQLite (`randomblob`), como `randomBytes(n)`.
    fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }
}

/// `row.project_id ? String(row.project_id) : null`.
fn opt_text(value: Option<String>) -> Value {
    match value {
        Some(value) => Value::String(value),
        None => Value::Null,
    }
}

/// `value || null` para o campo opcional já convertido.
fn opt_owned(value: Option<String>) -> Value {
    match value {
        Some(value) if !value.is_empty() => Value::String(value),
        _ => Value::Null,
    }
}

/// `String(value || fallback)` (fallback quando falsy, como o `||` do JS).
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// `Math.min(max, Math.max(min, Number(value) || fallback))`.
fn clamp_number(value: Option<&Value>, min: f64, max: f64, fallback: f64) -> f64 {
    let parsed = value.map(js_number).unwrap_or(f64::NAN);
    let parsed = if parsed.is_nan() || parsed == 0.0 {
        fallback
    } else {
        parsed
    };
    parsed.max(min).min(max)
}

/// `Number(value)` do JS (subset usado pelo mock server).
fn js_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(boolean) => {
            if *boolean {
                1.0
            } else {
                0.0
            }
        }
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return 0.0;
            }
            trimmed.parse::<f64>().unwrap_or(f64::NAN)
        }
        Value::Array(items) => {
            let joined = items.iter().map(js_string).collect::<Vec<_>>().join(",");
            js_number(&Value::String(joined))
        }
        Value::Object(_) => f64::NAN,
    }
}

/// Número JSON como o JS: inteiro quando integral, senão decimal.
fn js_number_value(number: f64) -> Value {
    if number.is_finite() && number.fract() == 0.0 && number.abs() < 9.007_199_254_740_992e15 {
        Value::from(number as i64)
    } else {
        Value::from(number)
    }
}

fn now_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_DDL: &str = r#"
CREATE TABLE coding_session_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  project_id TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_calls_json TEXT,
  tool_call_id TEXT,
  tool_name TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_approved INTEGER NOT NULL DEFAULT 0,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'standby',
  tools_json TEXT NOT NULL DEFAULT '[]',
  last_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE app_state_snapshots (
  namespace TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"#;

    fn message(session: &str, content: &str) -> CodingMessageInput {
        CodingMessageInput {
            session_id: session.to_owned(),
            project_id: Some("proj-1".to_owned()),
            role: "user".to_owned(),
            content: content.to_owned(),
            tool_calls: None,
            tool_call_id: None,
            tool_name: None,
        }
    }

    const NOW: &str = "2026-01-01T00:00:00.000Z";

    #[test]
    fn mensagens_roundtrip_com_slices_e_ordem() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = {
            let conn = crate::write_support::open_writable(&path).unwrap();
            conn.execute_batch(TEST_DDL).unwrap();
            StudiosRepository { conn }
        };

        let long = "á🚀".repeat(20_000); // > 32000 unidades UTF-16
        let mut input = message("sess-1", &long);
        input.tool_calls = Some(serde_json::json!([{ "id": "t1" }]));
        let saved = repo.append_coding_message(&input, NOW).unwrap();
        assert_eq!(saved["session_id"], "sess-1");
        assert_eq!(saved["project_id"], "proj-1");
        assert_eq!(saved["tool_calls"], serde_json::json!([{ "id": "t1" }]));
        // O conteúdo da RESPOSTA é o original; o do banco é cortado em 32000.
        assert_eq!(saved["content"].as_str().unwrap(), long);
        let list = repo.list_coding_messages("sess-1").unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0]["content"].as_str().unwrap().encode_utf16().count() <= 32_000);
        assert_eq!(list[0]["tool_calls"], serde_json::json!([{ "id": "t1" }]));

        // tool_calls inválido no banco → chave omitida na leitura.
        repo.connection()
            .execute(
                "INSERT INTO coding_session_messages (session_id, role, content, tool_calls_json, created_at)
                 VALUES ('sess-1', 'user', 'x', '{inválido', ?1)",
                [NOW],
            )
            .unwrap();
        let list = repo.list_coding_messages("sess-1").unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[1].get("tool_calls").is_none());

        assert_eq!(repo.clear_coding_messages("sess-1").unwrap(), 2);
        assert!(repo.list_coding_messages("sess-1").unwrap().is_empty());
    }

    #[test]
    fn mock_endpoints_criam_substituem_e_apagam() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = {
            let conn = crate::write_support::open_writable(&path).unwrap();
            conn.execute_batch(TEST_DDL).unwrap();
            StudiosRepository { conn }
        };

        let first = repo
            .create_mock_endpoint(
                &serde_json::json!({ "path": "api/x", "method": "get", "status_code": "700", "latency_ms": -5 }),
                NOW,
            )
            .unwrap();
        assert_eq!(first["path"], "/api/x");
        assert_eq!(first["method"], "GET");
        assert_eq!(first["status_code"], 599);
        assert_eq!(first["latency_ms"], 0);
        assert_eq!(
            first["response_body"],
            serde_json::json!({ "status": "ok" })
        );
        assert_eq!(first["enabled"], true);
        assert!(first["id"].as_str().unwrap().starts_with("mock_"));

        let second = repo
            .create_mock_endpoint(
                &serde_json::json!({ "path": "/api/x", "method": "GET", "enabled": false }),
                NOW,
            )
            .unwrap();
        let saved = repo
            .load_snapshot(MOCK_ENDPOINTS_NAMESPACE)
            .unwrap()
            .unwrap();
        assert_eq!(
            saved.as_array().unwrap().len(),
            1,
            "mesmo método+caminho substitui"
        );
        assert_eq!(saved[0]["id"], second["id"]);

        repo.delete_mock_endpoint(second["id"].as_str().unwrap(), NOW)
            .unwrap();
        let saved = repo
            .load_snapshot(MOCK_ENDPOINTS_NAMESPACE)
            .unwrap()
            .unwrap();
        assert!(saved.as_array().unwrap().is_empty());
    }

    #[test]
    fn approvals_decide_atualiza_so_quando_encontrado() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = {
            let conn = crate::write_support::open_writable(&path).unwrap();
            conn.execute_batch(TEST_DDL).unwrap();
            StudiosRepository { conn }
        };
        let approvals = serde_json::json!([
            { "id": "ap1", "status": "pending" },
            { "id": 7, "status": "pending" }
        ]);
        repo.save_snapshot(APPROVALS_NAMESPACE, &approvals, NOW)
            .unwrap();

        assert!(repo.decide_approval("ap1", "approved", NOW).unwrap());
        assert!(
            !repo.decide_approval("7", "approved", NOW).unwrap(),
            "id numérico não casa com string"
        );
        let saved = repo.load_snapshot(APPROVALS_NAMESPACE).unwrap().unwrap();
        assert_eq!(saved[0]["status"], "approved");
        assert_eq!(saved[1]["status"], "pending");
    }

    #[test]
    fn mcp_servers_projetam_campos_do_node() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = {
            let conn = crate::write_support::open_writable(&path).unwrap();
            conn.execute_batch(TEST_DDL).unwrap();
            conn.execute(
                "INSERT INTO mcp_servers (id, name, transport, endpoint, is_approved, is_builtin, status, tools_json, created_at, updated_at)
                 VALUES ('m1', 'Servidor', 'weird', 'http://x', 1, 0, 'offline', '[{\"name\":\"t\"}]', '2026-01-01', '2026-01-02')",
                [],
            )
            .unwrap();
            StudiosRepository { conn }
        };
        let servers = repo.list_mcp_servers().unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0]["transport"], "stdio");
        assert_eq!(servers[0]["status"], "standby");
        assert_eq!(servers[0]["is_approved"], true);
        assert_eq!(servers[0]["tools"], serde_json::json!([{ "name": "t" }]));
        assert_eq!(servers[0]["last_checked_at"], Value::Null);
        let keys: Vec<&str> = servers[0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "id",
                "name",
                "transport",
                "endpoint",
                "description",
                "is_approved",
                "is_builtin",
                "status",
                "tools",
                "last_checked_at",
                "created_at",
                "updated_at"
            ]
        );
    }
}
