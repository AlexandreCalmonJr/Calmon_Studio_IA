//! Operações estruturadas das migrações SQLite v6-v12 e schema auxiliar v13.
//! Fonte congelada: server/brain/migrations/registry.ts no commit
//! a2a423342112d2df6fa2636143ef8e2092f04cca.
//! Este módulo não é chamado pelo startup; a integração ocorrerá após revisão
//! do baseline e do backup verificado.

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
#[cfg(any(test, feature = "writer"))]
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy, Serialize)]
pub struct GuardedIndex {
    pub table: &'static str,
    pub index: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<&'static [&'static str]>,
    pub sql: &'static str,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct AddedColumn {
    pub table: &'static str,
    pub column: &'static str,
    pub definition: &'static str,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Retention {
    pub table: &'static str,
    pub column: &'static str,
    pub max_age_days: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct ProductMigration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static [&'static str],
    pub guarded_indexes: &'static [GuardedIndex],
    pub added_columns: &'static [AddedColumn],
    pub retention: Option<Retention>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg(any(test, feature = "writer"))]
struct ChecksumPayload<'a> {
    format: &'static str,
    version: i64,
    name: &'static str,
    sql: &'a [&'static str],
    #[serde(rename = "guardedSql")]
    guarded_sql: &'a [GuardedIndex],
    #[serde(rename = "addColumns")]
    add_columns: &'a [AddedColumn],
    retention: Option<Retention>,
}

impl ProductMigration {
    /// SHA-256 compatível com o JSON canônico do registro TypeScript histórico.
    #[cfg(any(test, feature = "writer"))]
    pub(crate) fn checksum(&self) -> Result<String, serde_json::Error> {
        let payload = ChecksumPayload {
            format: "calmon-migrations-v1",
            version: self.version,
            name: self.name,
            sql: self.sql,
            guarded_sql: self.guarded_indexes,
            add_columns: self.added_columns,
            retention: self.retention,
        };
        let bytes = serde_json::to_vec(&payload)?;
        Ok(Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect())
    }

    /// Reconhece a migração no schema atual sem executar DDL/DML.
    pub fn is_applied(&self, db: &Connection) -> Result<bool, rusqlite::Error> {
        match self.version {
            6 => {
                for item in self.guarded_indexes {
                    if !table_exists(db, item.table)? {
                        continue;
                    }
                    if let Some(columns) = item.columns {
                        if !has_columns(db, item.table, columns)? {
                            continue;
                        }
                    }
                    if !index_exists(db, item.index)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            7 => {
                let Some(rule) = self.retention else {
                    return Ok(false);
                };
                let _ = rule;
                Ok(legacy_schema_version(db, 2)?.is_some())
            }
            8..=11 => {
                let required: &[(&str, &[&str])] = match self.version {
                    8 => &[(
                        "provider_vault_keys",
                        &["detected_models_json", "enabled_models_json"],
                    )],
                    9 => &[
                        (
                            "chat_sessions",
                            &["pinned", "folder_id", "project_id", "settings_json"],
                        ),
                        (
                            "chat_messages",
                            &[
                                "parent_message_id",
                                "branch_index",
                                "is_active_branch",
                                "attachments_json",
                                "telemetry_json",
                                "citations_json",
                            ],
                        ),
                    ],
                    10 => &[
                        (
                            "agent_cores",
                            &[
                                "skill_markdown",
                                "blueprint_id",
                                "blueprint_version",
                                "package_hash",
                                "customized_at",
                            ],
                        ),
                        ("agent_references", &["origin"]),
                        (
                            "skills",
                            &[
                                "slug",
                                "version",
                                "when_to_use",
                                "keywords_json",
                                "body_markdown",
                                "content_hash",
                                "blueprint_version",
                            ],
                        ),
                    ],
                    11 => &[
                        ("agent_conversation_history", &["owner_user_id"]),
                        ("agent_workspaces", &["owner_user_id"]),
                    ],
                    _ => &[],
                };
                for (table, columns) in required {
                    if !has_columns(db, table, columns)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            12 => Ok(index_exists(db, "idx_agent_history_owner_role_session")?
                && index_exists(db, "idx_agent_workspaces_owner_active")?),
            13 => Ok(has_columns(
                db,
                "assistant_intent_notifications",
                &[
                    "id",
                    "user_id",
                    "kind",
                    "title",
                    "body",
                    "source_type",
                    "source_id",
                    "dedupe_key",
                    "status",
                    "scheduled_for",
                    "created_at",
                    "delivered_at",
                ],
            )? && has_unique_index_on_columns(
                db,
                "assistant_intent_notifications",
                &["user_id", "dedupe_key"],
            )?),
            _ => Ok(false),
        }
    }

    /// Aplica operações exatamente uma vez dentro da transação do chamador.
    pub fn apply(&self, db: &Connection, now_ms: i64) -> Result<(), rusqlite::Error> {
        for statement in self.sql {
            db.execute_batch(statement)?;
        }
        for item in self.guarded_indexes {
            if !table_exists(db, item.table)? {
                continue;
            }
            if let Some(columns) = item.columns {
                if !has_columns(db, item.table, columns)? {
                    continue;
                }
            }
            db.execute_batch(item.sql)?;
        }
        for item in self.added_columns {
            if !table_exists(db, item.table)? || has_columns(db, item.table, &[item.column])? {
                continue;
            }
            let sql = format!(
                "ALTER TABLE {} ADD COLUMN {} {}",
                quote_identifier(item.table),
                quote_identifier(item.column),
                item.definition
            );
            db.execute_batch(&sql)?;
        }
        if let Some(rule) = self.retention {
            if table_exists(db, rule.table)? && has_columns(db, rule.table, &[rule.column])? {
                let cutoff = now_ms.saturating_sub(rule.max_age_days.saturating_mul(86_400_000));
                let sql = format!(
                    "DELETE FROM {} WHERE {} IS NOT NULL AND {} < ?1",
                    quote_identifier(rule.table),
                    quote_identifier(rule.column),
                    quote_identifier(rule.column)
                );
                db.execute(&sql, [cutoff])?;
            }
        }
        Ok(())
    }
}

fn quote_identifier(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn table_exists(db: &Connection, table: &str) -> Result<bool, rusqlite::Error> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |r| r.get(0),
    )
}
fn index_exists(db: &Connection, index: &str) -> Result<bool, rusqlite::Error> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name=?1)",
        [index],
        |r| r.get(0),
    )
}
fn has_columns(db: &Connection, table: &str, expected: &[&str]) -> Result<bool, rusqlite::Error> {
    if !table_exists(db, table)? {
        return Ok(false);
    }
    let sql = format!("PRAGMA table_info({})", quote_identifier(table));
    let mut stmt = db.prepare(&sql)?;
    let names = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<std::collections::HashSet<_>, _>>()?;
    Ok(expected.iter().all(|column| names.contains(*column)))
}
fn has_unique_index_on_columns(
    db: &Connection,
    table: &str,
    expected_columns: &[&str],
) -> Result<bool, rusqlite::Error> {
    if !table_exists(db, table)? {
        return Ok(false);
    }
    let list_sql = format!("PRAGMA index_list({})", quote_identifier(table));
    let mut list_statement = db.prepare(&list_sql)?;
    let indexes = list_statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(1)?, row.get::<_, i64>(2)? != 0))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(list_statement);

    for (index_name, is_unique) in indexes {
        if !is_unique {
            continue;
        }
        let info_sql = format!("PRAGMA index_info({})", quote_identifier(&index_name));
        let mut info_statement = db.prepare(&info_sql)?;
        let columns = info_statement
            .query_map([], |row| row.get::<_, Option<String>>(2))?
            .collect::<Result<Vec<_>, _>>()?;
        if columns.len() == expected_columns.len()
            && columns
                .iter()
                .zip(expected_columns)
                .all(|(actual, expected)| actual.as_deref() == Some(*expected))
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn legacy_schema_version(db: &Connection, version: i64) -> Result<Option<i64>, rusqlite::Error> {
    let exists = table_exists(db, "schema_migrations")?;
    if !exists {
        return Ok(None);
    }
    db.query_row(
        "SELECT version FROM schema_migrations WHERE version=?1",
        [version],
        |r| r.get(0),
    )
    .optional()
}

const V6_INDEXES: &[GuardedIndex] = &[
    GuardedIndex { table:"chat_messages", index:"idx_chat_messages_session_created", columns:Some(&["session_id","created_at"]), sql:"CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON chat_messages(session_id, created_at);" },
    GuardedIndex { table:"memories", index:"idx_memories_layer_created", columns:None, sql:"CREATE INDEX IF NOT EXISTS idx_memories_layer_created ON memories(layer, created_at);" },
    GuardedIndex { table:"agent_runs", index:"idx_durable_runs_owner_created", columns:Some(&["owner_user_id","created_at"]), sql:"CREATE INDEX IF NOT EXISTS idx_durable_runs_owner_created ON agent_runs(owner_user_id, created_at);" },
];
const V8_COLUMNS: &[AddedColumn] = &[
    AddedColumn {
        table: "provider_vault_keys",
        column: "detected_models_json",
        definition: "TEXT NOT NULL DEFAULT '[]'",
    },
    AddedColumn {
        table: "provider_vault_keys",
        column: "enabled_models_json",
        definition: "TEXT NOT NULL DEFAULT '[]'",
    },
];
const V9_COLUMNS: &[AddedColumn] = &[
    AddedColumn {
        table: "chat_sessions",
        column: "pinned",
        definition: "INTEGER NOT NULL DEFAULT 0",
    },
    AddedColumn {
        table: "chat_sessions",
        column: "folder_id",
        definition: "TEXT",
    },
    AddedColumn {
        table: "chat_sessions",
        column: "project_id",
        definition: "TEXT",
    },
    AddedColumn {
        table: "chat_sessions",
        column: "settings_json",
        definition: "TEXT NOT NULL DEFAULT '{}'",
    },
    AddedColumn {
        table: "chat_messages",
        column: "parent_message_id",
        definition: "TEXT",
    },
    AddedColumn {
        table: "chat_messages",
        column: "branch_index",
        definition: "INTEGER NOT NULL DEFAULT 0",
    },
    AddedColumn {
        table: "chat_messages",
        column: "is_active_branch",
        definition: "INTEGER NOT NULL DEFAULT 1",
    },
    AddedColumn {
        table: "chat_messages",
        column: "attachments_json",
        definition: "TEXT NOT NULL DEFAULT '[]'",
    },
    AddedColumn {
        table: "chat_messages",
        column: "telemetry_json",
        definition: "TEXT",
    },
    AddedColumn {
        table: "chat_messages",
        column: "citations_json",
        definition: "TEXT NOT NULL DEFAULT '[]'",
    },
];
const V10_COLUMNS: &[AddedColumn] = &[
    AddedColumn {
        table: "agent_cores",
        column: "skill_markdown",
        definition: "TEXT NOT NULL DEFAULT ''",
    },
    AddedColumn {
        table: "agent_cores",
        column: "blueprint_id",
        definition: "TEXT",
    },
    AddedColumn {
        table: "agent_cores",
        column: "blueprint_version",
        definition: "INTEGER NOT NULL DEFAULT 0",
    },
    AddedColumn {
        table: "agent_cores",
        column: "package_hash",
        definition: "TEXT",
    },
    AddedColumn {
        table: "agent_cores",
        column: "customized_at",
        definition: "TEXT",
    },
    AddedColumn {
        table: "agent_references",
        column: "origin",
        definition: "TEXT NOT NULL DEFAULT 'blueprint'",
    },
    AddedColumn {
        table: "skills",
        column: "slug",
        definition: "TEXT",
    },
    AddedColumn {
        table: "skills",
        column: "version",
        definition: "TEXT NOT NULL DEFAULT '1.0.0'",
    },
    AddedColumn {
        table: "skills",
        column: "when_to_use",
        definition: "TEXT NOT NULL DEFAULT ''",
    },
    AddedColumn {
        table: "skills",
        column: "keywords_json",
        definition: "TEXT NOT NULL DEFAULT '[]'",
    },
    AddedColumn {
        table: "skills",
        column: "body_markdown",
        definition: "TEXT NOT NULL DEFAULT ''",
    },
    AddedColumn {
        table: "skills",
        column: "content_hash",
        definition: "TEXT",
    },
    AddedColumn {
        table: "skills",
        column: "blueprint_version",
        definition: "INTEGER NOT NULL DEFAULT 0",
    },
];
const V11_COLUMNS: &[AddedColumn] = &[
    AddedColumn {
        table: "agent_conversation_history",
        column: "owner_user_id",
        definition: "TEXT NOT NULL DEFAULT 'admin'",
    },
    AddedColumn {
        table: "agent_workspaces",
        column: "owner_user_id",
        definition: "TEXT NOT NULL DEFAULT 'admin'",
    },
];
const V12_SQL: &[&str] = &[
    "UPDATE agent_conversation_history SET owner_user_id='admin' WHERE owner_user_id IS NULL OR TRIM(owner_user_id)='';",
    "UPDATE agent_workspaces SET owner_user_id='admin' WHERE owner_user_id IS NULL OR TRIM(owner_user_id)='';",
    "CREATE INDEX IF NOT EXISTS idx_agent_history_owner_role_session ON agent_conversation_history(owner_user_id, agent_role, session_id, id ASC);",
    "CREATE INDEX IF NOT EXISTS idx_agent_workspaces_owner_active ON agent_workspaces(owner_user_id, is_active);",
];

/// Schema opcional de notificações, historicamente criado sob demanda pelo
/// notifier Node. A versão 13 o provisiona explicitamente para o runtime Rust.
pub const PRODUCT_SCHEMA_MIGRATION_V13: ProductMigration = ProductMigration {
    version: 13,
    name: "013_assistant_intent_notifications",
    sql: &[concat!(
        "CREATE TABLE IF NOT EXISTS assistant_intent_notifications (",
        "id TEXT PRIMARY KEY,",
        "user_id TEXT NOT NULL,",
        "kind TEXT NOT NULL,",
        "title TEXT NOT NULL,",
        "body TEXT NOT NULL,",
        "source_type TEXT,",
        "source_id TEXT,",
        "dedupe_key TEXT,",
        "status TEXT NOT NULL DEFAULT 'unread',",
        "scheduled_for TEXT,",
        "created_at TEXT NOT NULL,",
        "delivered_at TEXT,",
        "UNIQUE(user_id, dedupe_key)",
        ");"
    )],
    guarded_indexes: &[],
    added_columns: &[],
    retention: None,
};

pub const PRODUCT_SCHEMA_MIGRATIONS_V6_V12: &[ProductMigration] = &[
    ProductMigration {
        version: 6,
        name: "006_composite_indices",
        sql: &[],
        guarded_indexes: V6_INDEXES,
        added_columns: &[],
        retention: None,
    },
    ProductMigration {
        version: 7,
        name: "007_retention_cleanup_90d",
        sql: &[],
        guarded_indexes: &[],
        added_columns: &[],
        retention: Some(Retention {
            table: "auth_sessions",
            column: "expires_at",
            max_age_days: 90,
        }),
    },
    ProductMigration {
        version: 8,
        name: "008_provider_vault_columns",
        sql: &[],
        guarded_indexes: &[],
        added_columns: V8_COLUMNS,
        retention: None,
    },
    ProductMigration {
        version: 9,
        name: "009_chat_studio_columns",
        sql: &[],
        guarded_indexes: &[],
        added_columns: V9_COLUMNS,
        retention: None,
    },
    ProductMigration {
        version: 10,
        name: "010_agent_package_columns",
        sql: &[],
        guarded_indexes: &[],
        added_columns: V10_COLUMNS,
        retention: None,
    },
    ProductMigration {
        version: 11,
        name: "011_owner_scope_agent_history_workspaces",
        sql: &[],
        guarded_indexes: &[],
        added_columns: V11_COLUMNS,
        retention: None,
    },
    ProductMigration {
        version: 12,
        name: "012_owner_scope_backfill_indexes",
        sql: V12_SQL,
        guarded_indexes: &[],
        added_columns: &[],
        retention: None,
    },
];
