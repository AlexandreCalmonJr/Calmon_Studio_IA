//! Repositório do domínio `integrations` (Fase 4, Lote U).
//!
//! Espelha as 4 escritas de estado de `server/routes/integrationsRouter.ts` que
//! persistem `integration_connectors`/`context_sets` em `app_state_snapshots`:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`IntegrationsRepository::update_connector`] | `PUT /integrations/:id` |
//! | [`IntegrationsRepository::create_context_set`] | `POST /integrations/context-sets` |
//! | [`IntegrationsRepository::update_context_set_agents`] | `PUT /integrations/context-sets/:id/agents` |
//! | [`IntegrationsRepository::delete_context_set`] | `DELETE /integrations/context-sets/:id` |
//!
//! As 9 rotas adiadas (GitHub inspect/import-skill, Figma sync, GitHub
//! inspect/incorporate e os 4 endpoints de OAuth) dependem de rede externa,
//! IA, OAuth ou de mutações multi-namespace do estado do Node; elas continuam
//! no Express (ver o módulo `routes/integrations.rs` do `calmon-api`).
//!
//! ## Escrita
//!
//! O runtime só abre conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa CÓPIA de banco com `test-writable`. Toda
//! mutação roda em `BEGIN IMMEDIATE` (ADR-008) e regrava os DOIS namespaces,
//! como o `persistIntegrations()` do Express.

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Map, Value};

use crate::write_support::ImmediateTx;
use crate::StorageError;

/// `serverState.integrationConnectors` em `app_state_snapshots`.
pub const INTEGRATION_CONNECTORS_NAMESPACE: &str = "integration_connectors";
/// `serverState.contextSets` em `app_state_snapshots`.
pub const CONTEXT_SETS_NAMESPACE: &str = "context_sets";

/// `saveStateNamespace` (`maintenanceRepo.ts:31-38`).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";
/// `loadStateNamespace` (`maintenanceRepo.ts:44-47`).
pub const LOAD_STATE_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";

/// Erros do domínio `integrations`.
#[derive(Debug, thiserror::Error)]
pub enum IntegrationsError {
    /// Namespace obrigatório ausente no snapshot (o Node semeia no boot).
    #[error("Estado do domínio integrations ausente no snapshot: {0}")]
    StateMissing(&'static str),
    /// Validação de corpo idêntica à mensagem do Express (400).
    #[error("{0}")]
    Validation(String),
    #[error(transparent)]
    Storage(#[from] StorageError),
}

impl From<rusqlite::Error> for IntegrationsError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Storage(StorageError::Rusqlite(value))
    }
}

impl From<serde_json::Error> for IntegrationsError {
    fn from(value: serde_json::Error) -> Self {
        Self::Storage(StorageError::Json(value))
    }
}

/// `String(value)` do JavaScript para os valores que chegam em JSON.
pub fn js_to_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(boolean) => boolean.to_string(),
        Value::Number(number) => js_number_to_string(number),
        Value::String(string) => string.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => js_to_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// `String(number)`: inteiros sem `.0`, o resto como o JS imprime.
fn js_number_to_string(number: &serde_json::Number) -> String {
    if let Some(integer) = number.as_i64() {
        return integer.to_string();
    }
    if let Some(unsigned) = number.as_u64() {
        return unsigned.to_string();
    }
    let float = number.as_f64().unwrap_or(f64::NAN);
    if float.is_finite() && float.fract() == 0.0 {
        return format!("{float:.0}");
    }
    float.to_string()
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if crate::workflows::js_truthy(value) => js_to_string(value),
        _ => fallback.to_owned(),
    }
}

/// `Math.max(40, Math.round(content.length / 4))` (length em unidades UTF-16).
pub fn context_token_estimate(content: &str) -> i64 {
    let units = crate::workflows::js_len(content);
    let rounded = (units as f64 / 4.0).round() as i64;
    rounded.max(40)
}

fn set_field(record: &mut Value, key: &str, value: Value) {
    if let Value::Object(map) = record {
        map.insert(key.to_owned(), value);
        return;
    }
    let mut map = Map::new();
    map.insert(key.to_owned(), value);
    *record = Value::Object(map);
}

/// Repositório do domínio `integrations` sobre uma conexão SQLite (read-only ou
/// gravável conforme o construtor).
#[derive(Debug)]
pub struct IntegrationsRepository {
    conn: Connection,
}

impl IntegrationsRepository {
    /// Abre em modo READ-ONLY (leitura do snapshot).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita em teste/equivalência ou no runtime sob lease.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// Timestamp ISO-8601 com milissegundos (mesmo formato de `nowIso()`).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Hex aleatório do próprio SQLite (`crypto.randomBytes(n)` do Node).
    pub fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    fn load_namespace_raw(&self, namespace: &str) -> Result<Option<String>, StorageError> {
        Ok(self
            .conn
            .query_row(LOAD_STATE_SQL, [namespace], |row| row.get(0))
            .optional()?)
    }

    fn load_namespace(&self, namespace: &str) -> Result<Option<Value>, StorageError> {
        let Some(raw) = self.load_namespace_raw(namespace)? else {
            return Ok(None);
        };
        Ok(serde_json::from_str(&raw).ok())
    }

    fn save_namespace(
        &self,
        namespace: &str,
        payload: &Value,
        now: &str,
    ) -> Result<(), StorageError> {
        let raw = serde_json::to_string(payload)?;
        self.conn
            .prepare_cached(SAVE_STATE_SQL)?
            .execute(params![namespace, raw, now])?;
        Ok(())
    }

    /// `loadStateNamespace('integration_connectors')` já parseado (só array).
    pub fn load_connectors(&self) -> Result<Option<Vec<Value>>, StorageError> {
        Ok(self
            .load_namespace(INTEGRATION_CONNECTORS_NAMESPACE)?
            .and_then(|value| value.as_array().cloned()))
    }

    /// `loadStateNamespace('context_sets')` já parseado (só array).
    pub fn load_context_sets(&self) -> Result<Option<Vec<Value>>, StorageError> {
        Ok(self
            .load_namespace(CONTEXT_SETS_NAMESPACE)?
            .and_then(|value| value.as_array().cloned()))
    }

    /// Catálogo padrão de conectores da Loja (equivalente ao boot do Express).
    pub fn default_connectors() -> Vec<Value> {
        let items = [
            ("github", "GitHub", "Repositórios, pull requests e issues."),
            ("figma", "Figma", "Arquivos e componentes de design."),
            ("huggingface", "Hugging Face", "Modelos e conjuntos de dados de IA."),
            ("google", "Google", "Serviços da conta Google."),
            ("gmail", "Gmail", "Leitura e envio de e-mails."),
            ("google_drive", "Google Drive", "Arquivos e pastas no Drive."),
            ("google_calendar", "Google Calendar", "Agenda e eventos."),
            ("slack", "Slack", "Canais e mensagens do workspace."),
            ("notion", "Notion", "Páginas e bases de conhecimento."),
            ("outlook", "Outlook", "E-mails e agenda da conta Microsoft."),
        ];
        items
            .into_iter()
            .map(|(id, name, tagline)| {
                json!({
                    "id": id,
                    "name": name,
                    "tagline": tagline,
                    "connected": false,
                    "masked_token": "",
                    "target_ref": "",
                    "allowed_agents": []
                })
            })
            .collect()
    }

    /// Garante os snapshots dos dois namespaces antes de uma escrita: bancos
    /// limpos (sem `app_state_snapshots` de integrações) recebem o catálogo padrão.
    pub fn ensure_default_state(&self, now: &str) -> Result<(), IntegrationsError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        if self.load_connectors()?.is_none() {
            self.save_namespace(
                INTEGRATION_CONNECTORS_NAMESPACE,
                &Value::Array(Self::default_connectors()),
                now,
            )?;
        }
        if self.load_context_sets()?.is_none() {
            self.save_namespace(CONTEXT_SETS_NAMESPACE, &Value::Array(Vec::new()), now)?;
        }
        tx.commit()?;
        Ok(())
    }

    fn required_connectors(&self) -> Result<Vec<Value>, IntegrationsError> {
        self.load_connectors()?
            .ok_or(IntegrationsError::StateMissing(
                INTEGRATION_CONNECTORS_NAMESPACE,
            ))
    }

    fn required_context_sets(&self) -> Result<Vec<Value>, IntegrationsError> {
        self.load_context_sets()?
            .ok_or(IntegrationsError::StateMissing(CONTEXT_SETS_NAMESPACE))
    }

    /// `PUT /integrations/:id`: aplica os campos aceitos no conector e regrava
    /// `integration_connectors` + `context_sets` (como `persistIntegrations`).
    ///
    /// `Ok(None)` = id inexistente (404 no Express). O token puro não é gravado:
    /// só o `masked_token`, igual ao Node (o segredo vive na memória do Express).
    pub fn update_connector(
        &self,
        id: &str,
        body: &Value,
        now: &str,
    ) -> Result<Option<Value>, IntegrationsError> {
        let mut connectors = self.required_connectors()?;
        let context_sets = self.required_context_sets()?;

        let Some(index) = connectors
            .iter()
            .position(|connector| connector.get("id").and_then(Value::as_str) == Some(id))
        else {
            return Ok(None);
        };
        let mut connector = connectors[index].clone();

        if let Some(Value::Bool(connected)) = body.get("connected") {
            set_field(&mut connector, "connected", Value::Bool(*connected));
        }
        if let Some(Value::String(token)) = body.get("token") {
            let trimmed = token.trim();
            if !trimmed.is_empty() {
                set_field(
                    &mut connector,
                    "masked_token",
                    Value::String(crate::voice::mask_secret(trimmed)),
                );
            }
        }
        if let Some(Value::String(target_ref)) = body.get("target_ref") {
            set_field(
                &mut connector,
                "target_ref",
                Value::String(target_ref.trim().to_owned()),
            );
        }
        if let Some(Value::Array(allowed)) = body.get("allowed_agents") {
            set_field(
                &mut connector,
                "allowed_agents",
                Value::Array(
                    allowed
                        .iter()
                        .map(|role| Value::String(js_to_string(role)))
                        .collect(),
                ),
            );
        }
        set_field(
            &mut connector,
            "last_synced_at",
            Value::String(now.to_owned()),
        );
        connectors[index] = connector.clone();

        let tx = ImmediateTx::begin(&self.conn)?;
        self.save_namespace(
            INTEGRATION_CONNECTORS_NAMESPACE,
            &Value::Array(connectors),
            now,
        )?;
        self.save_namespace(CONTEXT_SETS_NAMESPACE, &Value::Array(context_sets), now)?;
        tx.commit()?;

        Ok(Some(connector))
    }

    /// `POST /integrations/context-sets` (201 no Express).
    ///
    /// `id` permite um identificador determinístico na equivalência; o runtime
    /// passa `None` e usa `ctx_<10 hex>` como o `crypto.randomBytes(5)` do Node.
    pub fn create_context_set(
        &self,
        body: &Value,
        now: &str,
        id: Option<&str>,
    ) -> Result<Value, IntegrationsError> {
        let name = string_or(body.get("name"), "").trim().to_owned();
        let content = string_or(body.get("content"), "").trim().to_owned();
        if name.is_empty() || content.is_empty() {
            return Err(IntegrationsError::Validation(
                "Nome e conteúdo são obrigatórios para o Context Set.".to_owned(),
            ));
        }

        let mut connectors = self.required_connectors()?;
        let mut context_sets = self.required_context_sets()?;

        let id = match id {
            Some(id) => id.to_owned(),
            None => format!("ctx_{}", self.random_hex(5)?),
        };
        let description = string_or(
            body.get("description"),
            "Pacote de contexto acoplável aos especialistas.",
        );
        let source_type = match body.get("source_type") {
            Some(value) if crate::workflows::js_truthy(value) => value.clone(),
            _ => Value::String("markdown".to_owned()),
        };
        let source_ref = string_or(body.get("source_ref"), "manual.md");
        let allowed_agents = match body.get("allowed_agents") {
            Some(Value::Array(items)) if !items.is_empty() => Value::Array(
                items
                    .iter()
                    .map(|role| Value::String(js_to_string(role)))
                    .collect(),
            ),
            _ => Value::Array(vec![Value::String("calmon_master".to_owned())]),
        };
        let tags = match body.get("tags") {
            Some(Value::Array(items)) => Value::Array(
                items
                    .iter()
                    .map(|tag| Value::String(js_to_string(tag)))
                    .collect(),
            ),
            _ => Value::Array(vec![Value::String("contexto".to_owned())]),
        };

        let mut created = Map::new();
        created.insert("id".to_owned(), Value::String(id));
        created.insert("name".to_owned(), Value::String(name));
        created.insert("description".to_owned(), Value::String(description));
        created.insert("source_type".to_owned(), source_type);
        created.insert("source_ref".to_owned(), Value::String(source_ref));
        created.insert("content".to_owned(), Value::String(content.clone()));
        created.insert(
            "token_estimate".to_owned(),
            Value::from(context_token_estimate(&content)),
        );
        created.insert("allowed_agents".to_owned(), allowed_agents);
        created.insert("tags".to_owned(), tags);
        created.insert("created_at".to_owned(), Value::String(now.to_owned()));
        created.insert("updated_at".to_owned(), Value::String(now.to_owned()));
        let created = Value::Object(created);

        context_sets.insert(0, created.clone());
        let tx = ImmediateTx::begin(&self.conn)?;
        self.save_namespace(
            INTEGRATION_CONNECTORS_NAMESPACE,
            &Value::Array(std::mem::take(&mut connectors)),
            now,
        )?;
        self.save_namespace(CONTEXT_SETS_NAMESPACE, &Value::Array(context_sets), now)?;
        tx.commit()?;

        Ok(created)
    }

    /// `PUT /integrations/context-sets/:id/agents`: troca `allowed_agents`
    /// (`[]` quando o corpo não traz array) e atualiza `updated_at`.
    pub fn update_context_set_agents(
        &self,
        id: &str,
        body: &Value,
        now: &str,
    ) -> Result<Option<Value>, IntegrationsError> {
        let connectors = self.required_connectors()?;
        let mut context_sets = self.required_context_sets()?;

        let Some(index) = context_sets
            .iter()
            .position(|context| context.get("id").and_then(Value::as_str) == Some(id))
        else {
            return Ok(None);
        };
        let allowed_agents = match body.get("allowed_agents") {
            Some(Value::Array(items)) => Value::Array(
                items
                    .iter()
                    .map(|role| Value::String(js_to_string(role)))
                    .collect(),
            ),
            _ => Value::Array(Vec::new()),
        };
        let mut context = context_sets[index].clone();
        set_field(&mut context, "allowed_agents", allowed_agents);
        set_field(&mut context, "updated_at", Value::String(now.to_owned()));
        context_sets[index] = context.clone();

        let tx = ImmediateTx::begin(&self.conn)?;
        self.save_namespace(
            INTEGRATION_CONNECTORS_NAMESPACE,
            &Value::Array(connectors),
            now,
        )?;
        self.save_namespace(CONTEXT_SETS_NAMESPACE, &Value::Array(context_sets), now)?;
        tx.commit()?;

        Ok(Some(context))
    }

    /// `DELETE /integrations/context-sets/:id`: remove (se existir) e regrava
    /// os dois namespaces. A rota Express responde `{deleted:true}` sempre.
    pub fn delete_context_set(&self, id: &str, now: &str) -> Result<(), IntegrationsError> {
        let connectors = self.required_connectors()?;
        let context_sets = self.required_context_sets()?;

        let remaining: Vec<Value> = context_sets
            .into_iter()
            .filter(|context| context.get("id").and_then(Value::as_str) != Some(id))
            .collect();

        let tx = ImmediateTx::begin(&self.conn)?;
        self.save_namespace(
            INTEGRATION_CONNECTORS_NAMESPACE,
            &Value::Array(connectors),
            now,
        )?;
        self.save_namespace(CONTEXT_SETS_NAMESPACE, &Value::Array(remaining), now)?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_db() -> (tempfile::TempDir, IntegrationsRepository) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("brain.db");
        std::fs::write(&file, []).unwrap();
        let repo = IntegrationsRepository::writable(&file).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        let now = "2026-01-01T00:00:00.000Z";
        repo.save_namespace(
            INTEGRATION_CONNECTORS_NAMESPACE,
            &json!([
                {"id":"github","name":"GitHub","connected":false,"masked_token":"","target_ref":"","allowed_agents":[]},
                {"id":"huggingface","name":"Hugging Face","connected":false,"masked_token":"","target_ref":"","allowed_agents":[]}
            ]),
            now,
        )
        .unwrap();
        repo.save_namespace(CONTEXT_SETS_NAMESPACE, &json!([]), now)
            .unwrap();
        (dir, repo)
    }

    #[test]
    fn mask_secret_espelha_o_node() {
        assert_eq!(crate::voice::mask_secret(""), "");
        assert_eq!(crate::voice::mask_secret("abc"), "••••••••");
        assert_eq!(
            crate::voice::mask_secret("ghp_1234567890"),
            "ghp_••••••7890"
        );
    }

    #[test]
    fn update_connector_aplica_campos_e_persiste_os_dois_namespaces() {
        let (_dir, repo) = temp_db();
        let now = "2026-01-02T00:00:00.000Z";
        let updated = repo
            .update_connector(
                "github",
                &json!({
                    "connected": true,
                    "token": "  ghp_abcdefghijkl  ",
                    "target_ref": "  acme/repo  ",
                    "allowed_agents": ["dev", 2, null]
                }),
                now,
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated["connected"], true);
        assert_eq!(updated["masked_token"], "ghp_••••••ijkl");
        assert_eq!(updated["target_ref"], "acme/repo");
        assert_eq!(updated["allowed_agents"], json!(["dev", "2", "null"]));
        assert_eq!(updated["last_synced_at"], now);

        let connectors = repo.load_connectors().unwrap().unwrap();
        assert_eq!(connectors[0]["connected"], true);
        assert_eq!(connectors[1]["connected"], false);
    }

    #[test]
    fn update_connector_inexistente_nao_escreve() {
        let (_dir, repo) = temp_db();
        let before = repo.load_connectors().unwrap();
        assert!(repo
            .update_connector(
                "nao_existe",
                &json!({"connected": true}),
                "2026-01-02T00:00:00.000Z"
            )
            .unwrap()
            .is_none());
        assert_eq!(repo.load_connectors().unwrap(), before);
    }

    #[test]
    fn context_set_cria_atualiza_e_remove() {
        let (_dir, repo) = temp_db();
        let now = "2026-01-02T00:00:00.000Z";
        let created = repo
            .create_context_set(
                &json!({"name": "  Contexto  ", "content": "  conteúdo útil  "}),
                now,
                Some("ctx_fixo"),
            )
            .unwrap();
        assert_eq!(created["id"], "ctx_fixo");
        assert_eq!(created["name"], "Contexto");
        assert_eq!(created["content"], "conteúdo útil");
        assert_eq!(
            created["description"],
            "Pacote de contexto acoplável aos especialistas."
        );
        assert_eq!(created["source_type"], "markdown");
        assert_eq!(created["source_ref"], "manual.md");
        assert_eq!(created["token_estimate"], 40);
        assert_eq!(created["allowed_agents"], json!(["calmon_master"]));
        assert_eq!(created["tags"], json!(["contexto"]));
        assert_eq!(created["created_at"], now);

        let updated = repo
            .update_context_set_agents("ctx_fixo", &json!({"allowed_agents": ["a", 1]}), now)
            .unwrap()
            .unwrap();
        assert_eq!(updated["allowed_agents"], json!(["a", "1"]));
        assert!(repo
            .update_context_set_agents("ctx_outro", &json!([]), now)
            .unwrap()
            .is_none());

        repo.delete_context_set("ctx_fixo", now).unwrap();
        assert!(repo.load_context_sets().unwrap().unwrap().is_empty());
        // Segundo DELETE é no-op e continua 200 no Express.
        repo.delete_context_set("ctx_fixo", now).unwrap();
    }

    #[test]
    fn context_set_valida_nome_e_conteudo() {
        let (_dir, repo) = temp_db();
        let err = repo
            .create_context_set(
                &json!({"name": "só nome"}),
                "2026-01-01T00:00:00.000Z",
                None,
            )
            .unwrap_err();
        assert_eq!(
            err.to_string(),
            "Nome e conteúdo são obrigatórios para o Context Set."
        );
        assert!(repo.load_context_sets().unwrap().unwrap().is_empty());
    }

    #[test]
    fn token_estimate_usa_unidades_utf16_e_minimo_40() {
        assert_eq!(context_token_estimate("abc"), 40);
        // 200 unidades UTF-16 → 50
        assert_eq!(context_token_estimate(&"x".repeat(200)), 50);
        // 202 unidades → round(50.5) = 51 (Math.round sobe)
        assert_eq!(context_token_estimate(&"x".repeat(202)), 51);
        // emoji conta 2 unidades
        assert_eq!(
            context_token_estimate(&format!("{}😀", "x".repeat(198))),
            50
        );
    }

    #[test]
    fn estado_ausente_vira_erro_claro() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("brain.db");
        std::fs::write(&file, []).unwrap();
        let repo = IntegrationsRepository::writable(&file).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        let err = repo
            .update_connector("github", &json!({}), "2026-01-01T00:00:00.000Z")
            .unwrap_err();
        assert!(matches!(
            err,
            IntegrationsError::StateMissing(INTEGRATION_CONNECTORS_NAMESPACE)
        ));
    }
}
