//! Repositório do domínio `security` (Fase 4/5, Lote P).
//!
//! Espelha as escritas de `server/routes/securityRouter.ts` migradas para o
//! Axum sob `CALMON_RUST_WRITES=security`:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`SecurityRepository::set_network_isolation`] | `POST /security/network-isolation` |
//! | [`SecurityRepository::apply_policy`] | `POST /security/apply-policy` |
//! | [`SecurityRepository::update_permission_matrix`] | `PUT /security/permissions-matrix/:agentRole` |
//!
//! O Node persiste essas mutações em `app_state_snapshots`
//! (`persistStateNamespace` de `permissions_matrix`, `sentinel_incidents` e
//! `security_flags`) e em `audit_logs` (`recordAuditEntry` → `appendAuditLog`).
//! As leituras do domínio continuam recebendo o estado do Node por headers
//! internos: o snapshot pode não existir no primeiro boot, enquanto a memória
//! do Express sempre tem o estado default.
//!
//! ## Escrita
//!
//! O runtime só abre conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa CÓPIA de banco com `test-writable`. Toda
//! mutação roda em `BEGIN IMMEDIATE` (ADR-008).

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

use crate::workflows::{js_slice, js_string};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// `serverState.permissionsMatrix` em `app_state_snapshots`.
pub const PERMISSIONS_MATRIX_NAMESPACE: &str = "permissions_matrix";
/// `serverState.sentinelIncidents` em `app_state_snapshots`.
pub const SENTINEL_INCIDENTS_NAMESPACE: &str = "sentinel_incidents";
/// Flags de segurança (`networkIsolated`, `vaultLocked`, ...) em `app_state_snapshots`.
pub const SECURITY_FLAGS_NAMESPACE: &str = "security_flags";

/// `saveStateNamespace` (`maintenanceRepo.ts:31-38`).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";
/// `loadStateNamespace` (`maintenanceRepo.ts:44-47`).
pub const LOAD_STATE_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";
/// `appendAuditLog` do store (`server/brain/sqliteBrainStore.ts:362-366`).
pub const INSERT_AUDIT_LOG_SQL: &str = "INSERT INTO audit_logs \
     (id, action, actor, resource, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)";

/// Modos válidos de `PUT /security/permissions-matrix/:agentRole`.
pub const PERMISSION_MODES: [&str; 4] = ["read_only", "ask_approval", "autonomous", "blocked"];
/// Ações de capability aceitas pelo mesmo handler.
pub const PERMISSION_ACTIONS: [&str; 6] = [
    "read",
    "create",
    "modify_diff",
    "run_terminal",
    "network",
    "integrations",
];

/// `Date.now().toString(36)` usado no id do audit log.
fn base36(mut value: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).expect("base36 é ASCII")
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}

/// Insere/troca um campo de um objeto JSON preservando a ordem das chaves
/// existentes (o mesmo efeito de `obj[key] = value` no JS).
fn set_field(target: &mut Value, key: &str, value: Value) {
    match target {
        Value::Object(map) => {
            map.insert(key.to_owned(), value);
        }
        other => {
            let mut map = Map::new();
            map.insert(key.to_owned(), value);
            *other = Value::Object(map);
        }
    }
}

/// Repositório do domínio `security` sobre uma conexão SQLite gravável.
#[derive(Debug)]
pub struct SecurityRepository {
    conn: Connection,
}

impl SecurityRepository {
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

    /// `loadStateNamespace(namespace)` já parseado (`None` quando ausente ou
    /// JSON inválido, como o `null` do Node).
    pub fn load_namespace(&self, namespace: &str) -> Result<Option<Value>, StorageError> {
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

    /// `appendAuditLog` do store: id `aud_<ms base36>_<16 hex>`.
    ///
    /// O store faz `entry.actor || 'system'`: ator vazio vira `system` (mesma
    /// regra do Node, reproduzida aqui).
    pub fn append_audit_log(
        &self,
        action: &str,
        actor: &str,
        resource: &str,
        detail: &str,
        now: &str,
    ) -> Result<(), StorageError> {
        let id = format!("aud_{}_{}", base36(now_ms()), self.random_hex(8)?);
        let actor = if actor.is_empty() { "system" } else { actor };
        self.conn.execute(
            INSERT_AUDIT_LOG_SQL,
            params![id, action, actor, resource, detail, now],
        )?;
        Ok(())
    }

    /// `POST /security/network-isolation`: `flags.networkIsolated =
    /// Boolean(body.isolated)` + `persistSecurity()` da parte de flags.
    ///
    /// Recebe o objeto de flags atual do Node (via header interno) para
    /// reescrever o snapshot completo, como o Express faria a partir da memória.
    pub fn set_network_isolation(
        &self,
        flags: &Value,
        isolated: bool,
        now: &str,
    ) -> Result<Value, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut next = flags.clone();
        set_field(&mut next, "networkIsolated", Value::Bool(isolated));
        self.save_namespace(SECURITY_FLAGS_NAMESPACE, &next, now)?;
        tx.commit()?;
        Ok(serde_json::json!({ "isolated": isolated }))
    }

    /// `POST /security/apply-policy`: com o template `secret-guard` trava o
    /// Vault Lock, grava as flags e registra a auditoria.
    pub fn apply_policy(
        &self,
        flags: &Value,
        project_id: &str,
        template_id: &str,
        actor: &str,
        now: &str,
    ) -> Result<Value, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut next = flags.clone();
        if template_id == "secret-guard" {
            set_field(&mut next, "vaultLocked", Value::Bool(true));
        }
        self.save_namespace(SECURITY_FLAGS_NAMESPACE, &next, now)?;
        self.append_audit_log(
            "security.apply_policy",
            actor,
            &format!("{project_id}:{template_id}"),
            &format!("Política \"{template_id}\" aplicada ao projeto \"{project_id}\"."),
            now,
        )?;
        tx.commit()?;

        let mut out = Map::new();
        out.insert("status".to_owned(), Value::String("applied".to_owned()));
        out.insert(
            "project_id".to_owned(),
            Value::String(project_id.to_owned()),
        );
        out.insert(
            "template_id".to_owned(),
            Value::String(template_id.to_owned()),
        );
        out.insert("applied_at".to_owned(), Value::String(now.to_owned()));
        Ok(Value::Object(out))
    }

    /// `PUT /security/permissions-matrix/:agentRole`.
    ///
    /// Aplica só os campos aceitos (`mode` válido, `folder_scope` não vazio
    /// cortado em 64 unidades UTF-16, capabilities booleanas conhecidas),
    /// atualiza `updated_at`, grava o snapshot e a auditoria. Papel fora da
    /// matriz devolve `Ok(None)` sem escrever (404 no Express).
    pub fn update_permission_matrix(
        &self,
        matrix: &Value,
        agent_role: &str,
        body: &Value,
        actor: &str,
        now: &str,
    ) -> Result<Option<Value>, StorageError> {
        let mut rules: Vec<Value> = match matrix {
            Value::Array(items) => items.clone(),
            _ => Vec::new(),
        };
        let Some(index) = rules
            .iter()
            .position(|rule| rule.get("agent_role").and_then(Value::as_str) == Some(agent_role))
        else {
            return Ok(None);
        };

        let mut rule = rules[index].clone();
        if let Some(mode) = body.get("mode").and_then(Value::as_str) {
            if PERMISSION_MODES.contains(&mode) {
                set_field(&mut rule, "mode", Value::String(mode.to_owned()));
            }
        }
        if let Some(scope) = body.get("folder_scope").and_then(Value::as_str) {
            let trimmed = scope.trim();
            if !trimmed.is_empty() {
                set_field(
                    &mut rule,
                    "folder_scope",
                    Value::String(js_slice(trimmed, 64)),
                );
            }
        }
        if let Some(capabilities) = body.get("capabilities").filter(|value| value.is_object()) {
            if !rule
                .get("capabilities")
                .map(Value::is_object)
                .unwrap_or(false)
            {
                set_field(&mut rule, "capabilities", Value::Object(Map::new()));
            }
            if let Some(Value::Object(map)) = rule.get_mut("capabilities") {
                for action in PERMISSION_ACTIONS {
                    if let Some(flag) = capabilities.get(action).and_then(Value::as_bool) {
                        map.insert(action.to_owned(), Value::Bool(flag));
                    }
                }
            }
        }
        set_field(&mut rule, "updated_at", Value::String(now.to_owned()));

        let proper_name = js_string(rule.get("proper_name").unwrap_or(&Value::Null));
        let folder_scope = js_string(rule.get("folder_scope").unwrap_or(&Value::Null));
        let mode = js_string(rule.get("mode").unwrap_or(&Value::Null));

        rules[index] = rule.clone();
        let tx = ImmediateTx::begin(&self.conn)?;
        self.save_namespace(PERMISSIONS_MATRIX_NAMESPACE, &Value::Array(rules), now)?;
        self.append_audit_log(
            "security.update_permission_matrix",
            actor,
            &format!("{proper_name} ({folder_scope})"),
            &format!("Modo atualizado para {mode}"),
            now,
        )?;
        tx.commit()?;
        Ok(Some(rule))
    }
}

#[cfg(test)]
mod tests {
    use super::SecurityRepository;
    use serde_json::json;

    fn seeded_db(dir: &std::path::Path) -> std::path::PathBuf {
        let db = dir.join("brain.db");
        std::fs::write(&db, []).unwrap();
        let repo = SecurityRepository::writable(&db).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );
                 CREATE TABLE audit_logs (
                    id TEXT PRIMARY KEY,
                    action TEXT NOT NULL,
                    actor TEXT NOT NULL DEFAULT 'system',
                    resource TEXT NOT NULL,
                    detail TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        db
    }

    const NOW: &str = "2026-01-01T00:00:00.000Z";

    fn flags() -> serde_json::Value {
        json!({
            "networkIsolated": false,
            "killSwitchActive": false,
            "vaultLocked": true,
            "piiShieldEnabled": true,
            "quarantinedAgents": [],
            "onboardingCompleted": false,
            "brainAutoDistill": true
        })
    }

    fn matrix() -> serde_json::Value {
        json!([
            {
                "agent_role": "coding_agent",
                "agent_name": "Engenheiro de Código",
                "proper_name": "Dante",
                "mode": "ask_approval",
                "folder_scope": "workspace/src",
                "capabilities": {
                    "read": true, "create": true, "modify_diff": true,
                    "run_terminal": true, "network": false, "integrations": true
                },
                "updated_at": "2026-01-01T00:00:00.000Z"
            }
        ])
    }

    #[test]
    fn network_isolation_preserva_as_demais_flags() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = SecurityRepository::writable(&db).unwrap();

        let out = repo.set_network_isolation(&flags(), true, NOW).unwrap();
        assert_eq!(out, json!({"isolated": true}));

        let saved = repo.load_namespace("security_flags").unwrap().unwrap();
        assert_eq!(saved["networkIsolated"], true);
        assert_eq!(saved["vaultLocked"], true);
        assert_eq!(saved["brainAutoDistill"], true);
    }

    #[test]
    fn apply_policy_trava_vault_e_audita() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = SecurityRepository::writable(&db).unwrap();

        let out = repo
            .apply_policy(&flags(), "workspace", "strict-csp", "ana", NOW)
            .unwrap();
        assert_eq!(out["status"], "applied");
        assert_eq!(out["applied_at"], NOW);
        // strict-csp não mexe no Vault Lock.
        assert_eq!(
            repo.load_namespace("security_flags").unwrap().unwrap()["vaultLocked"],
            true
        );

        repo.apply_policy(&flags(), "p1", "secret-guard", "ana", NOW)
            .unwrap();
        let audit_count: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM audit_logs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(audit_count, 2);
    }

    #[test]
    fn matrix_aplica_so_os_campos_aceitos() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = SecurityRepository::writable(&db).unwrap();

        let rule = repo
            .update_permission_matrix(
                &matrix(),
                "coding_agent",
                &json!({
                    "mode": "blocked",
                    "folder_scope": "  workspace/outra  ",
                    "capabilities": { "read": false, "network": true, "bogus": true }
                }),
                "ana",
                NOW,
            )
            .unwrap()
            .unwrap();
        assert_eq!(rule["mode"], "blocked");
        assert_eq!(rule["folder_scope"], "workspace/outra");
        assert_eq!(rule["capabilities"]["read"], false);
        assert_eq!(rule["capabilities"]["network"], true);
        assert!(rule["capabilities"].get("bogus").is_none());
        assert_eq!(rule["updated_at"], NOW);
    }

    #[test]
    fn matrix_ignora_modo_invalido_e_escopo_vazio() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = SecurityRepository::writable(&db).unwrap();

        let rule = repo
            .update_permission_matrix(
                &matrix(),
                "coding_agent",
                &json!({ "mode": "root", "folder_scope": "   " }),
                "ana",
                NOW,
            )
            .unwrap()
            .unwrap();
        assert_eq!(rule["mode"], "ask_approval");
        assert_eq!(rule["folder_scope"], "workspace/src");
    }

    #[test]
    fn matrix_de_papel_desconhecido_nao_escreve() {
        let dir = tempfile::tempdir().unwrap();
        let db = seeded_db(dir.path());
        let repo = SecurityRepository::writable(&db).unwrap();

        let out = repo
            .update_permission_matrix(&matrix(), "fantasma", &json!({}), "ana", NOW)
            .unwrap();
        assert!(out.is_none());
        assert!(repo.load_namespace("permissions_matrix").unwrap().is_none());
    }
}
