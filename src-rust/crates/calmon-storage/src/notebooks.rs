//! Repositório de escrita do domínio `notebooks` (Fase 5).
//!
//! Espelha `server/notebooks/notebookEngine.ts` (o mesmo motor que o Express usa
//! em `server/routes/notebooksRouter.ts`):
//!
//! | Operação Rust | Método Node |
//! |---|---|
//! | [`NotebooksRepository::create_folder`] | `createFolder` |
//! | [`NotebooksRepository::delete_folder`] | `deleteFolder` |
//! | [`NotebooksRepository::add_source`] | `addSource` |
//! | [`NotebooksRepository::toggle_source_selected`] | `toggleSourceSelected` |
//! | [`NotebooksRepository::delete_source`] | `deleteSource` |
//! | [`NotebooksRepository::create_deliverable`] | `generateDeliverable` |
//!
//! Toda escrita roda em `BEGIN IMMEDIATE` (ADR-008). O runtime de produção só
//! abre a conexão gravável sob o lease do `calmon-api` (feature `writer`); a
//! equivalência usa a feature `test-writable` sobre CÓPIAS do banco.
//!
//! Defaults, truncamentos (`slice` em unidades UTF-16), validação de cor e
//! ordem das colunas são idênticos ao Node.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::write_support::ImmediateTx;
use crate::StorageError;

pub const INSERT_FOLDER_SQL: &str = "INSERT INTO assistant_folders \
     (id, user_id, name, color_hex, icon, description, created_at, updated_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)";

pub const DELETE_FOLDER_SQL: &str = "DELETE FROM assistant_folders WHERE id = ?1 AND user_id = ?2";

pub const FIND_FOLDER_SQL: &str = "SELECT id FROM assistant_folders WHERE id = ?1 AND user_id = ?2";

pub const TOUCH_FOLDER_SQL: &str =
    "UPDATE assistant_folders SET updated_at = ?1 WHERE id = ?2 AND user_id = ?3";

pub const LIST_FOLDERS_SQL: &str = "SELECT id, user_id, name, color_hex, icon, description, \
     created_at, updated_at FROM assistant_folders WHERE user_id = ?1 ORDER BY updated_at DESC";

pub const INSERT_SOURCE_SQL: &str = "INSERT INTO assistant_folder_sources \
     (id, folder_id, user_id, title, source_type, content, selected, created_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)";

pub const LIST_SOURCES_SQL: &str = "SELECT id, folder_id, user_id, title, source_type, content, \
     selected, created_at FROM assistant_folder_sources \
     WHERE folder_id = ?1 AND user_id = ?2 ORDER BY created_at ASC";

pub const UPDATE_SOURCE_SELECTED_SQL: &str = "UPDATE assistant_folder_sources SET selected = ?1 \
     WHERE id = ?2 AND folder_id = ?3 AND user_id = ?4";

pub const DELETE_SOURCE_SQL: &str = "DELETE FROM assistant_folder_sources \
     WHERE id = ?1 AND folder_id = ?2 AND user_id = ?3";

pub const INSERT_DELIVERABLE_SQL: &str = "INSERT INTO assistant_folder_deliverables \
     (id, folder_id, user_id, kind, title, content, created_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)";

pub const LIST_DELIVERABLES_SQL: &str = "SELECT id, folder_id, user_id, kind, title, content, \
     created_at FROM assistant_folder_deliverables \
     WHERE folder_id = ?1 AND user_id = ?2 ORDER BY created_at DESC";

/// Pasta de `assistant_folders` (mesmos campos e ordem do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotebookFolder {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub color_hex: String,
    pub icon: String,
    pub description: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Fonte de `assistant_folder_sources` (`selected` exposto como booleano).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotebookSource {
    pub id: String,
    pub folder_id: String,
    pub user_id: String,
    pub title: String,
    pub source_type: String,
    pub content: String,
    pub selected: bool,
    pub created_at: String,
}

/// Entrega de `assistant_folder_deliverables`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotebookDeliverable {
    pub id: String,
    pub folder_id: String,
    pub user_id: String,
    pub kind: String,
    pub title: String,
    pub content: String,
    pub created_at: String,
}

/// Entrada de `createFolder` (o `id`/`now` são injetados para equivalência).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateFolderInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub now: String,
}

/// Entrada de `addSource`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AddSourceInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_type: Option<String>,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected: Option<bool>,
    #[serde(default)]
    pub now: String,
}

/// Entrada de `generateDeliverable`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateDeliverableInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default)]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub now: String,
}

/// Repositório do domínio `notebooks` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct NotebooksRepository {
    conn: Connection,
}

impl NotebooksRepository {
    /// Abre em modo READ-ONLY (runtime de leitura; nenhuma escrita chega ao
    /// SQLite mesmo sem validação de SQL).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita: teste/equivalência (`test-writable`) ou runtime com
    /// lease (`writer`). Mesmos PRAGMAs do escritor Node.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    /// Conexão subjacente (o chamador decide se é read-only ou de teste).
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    // ---------------------------------------------------------------- leitura

    /// `listFolders`: `ORDER BY updated_at DESC`.
    pub fn list_folders(&self, user_id: &str) -> Result<Vec<NotebookFolder>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_FOLDERS_SQL)?;
        let rows = stmt.query_map([user_id], map_folder)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `listSources`: `ORDER BY created_at ASC`.
    pub fn list_sources(
        &self,
        user_id: &str,
        folder_id: &str,
    ) -> Result<Vec<NotebookSource>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_SOURCES_SQL)?;
        let rows = stmt.query_map(params![folder_id, user_id], map_source)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `listDeliverables`: `ORDER BY created_at DESC`.
    pub fn list_deliverables(
        &self,
        user_id: &str,
        folder_id: &str,
    ) -> Result<Vec<NotebookDeliverable>, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_DELIVERABLES_SQL)?;
        let rows = stmt.query_map(params![folder_id, user_id], map_deliverable)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // ---------------------------------------------------------------- escrita

    /// `createFolder`: valida/trunca a entrada e insere numa transação.
    pub fn create_folder(
        &self,
        user_id: &str,
        input: &CreateFolderInput,
    ) -> Result<NotebookFolder, StorageError> {
        let now = &input.now;
        let name = non_empty(&js_slice(input.name.trim(), 80), "Nova Pasta");
        let color_hex = match input.color_hex.as_deref() {
            Some(value) if is_hex_color(value) => value.to_owned(),
            _ => "#38bdf8".to_owned(),
        };
        let icon = non_empty(
            &js_slice(input.icon.as_deref().unwrap_or("folder").trim(), 32),
            "folder",
        );
        let description = js_slice(input.description.as_deref().unwrap_or("").trim(), 300);
        let id = match &input.id {
            Some(id) if !id.is_empty() => id.clone(),
            _ => self.generate_id("fld")?,
        };
        let folder = NotebookFolder {
            id,
            user_id: user_id.to_owned(),
            name,
            color_hex,
            icon,
            description,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn.execute(
            INSERT_FOLDER_SQL,
            params![
                &folder.id,
                &folder.user_id,
                &folder.name,
                &folder.color_hex,
                &folder.icon,
                &folder.description,
                &folder.created_at
            ],
        )?;
        tx.commit()?;
        Ok(folder)
    }

    /// `deleteFolder`: `changes > 0` (as fontes/entregas caem por cascata de FK).
    pub fn delete_folder(&self, user_id: &str, folder_id: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let changes = self
            .conn
            .prepare_cached(DELETE_FOLDER_SQL)?
            .execute(params![folder_id, user_id])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    /// `addSource`: `None` quando a pasta não existe (o Node lança e a rota
    /// responde 404). Insere a fonte e toca `assistant_folders.updated_at`.
    pub fn add_source(
        &self,
        user_id: &str,
        folder_id: &str,
        input: &AddSourceInput,
    ) -> Result<Option<NotebookSource>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let folder: Option<String> = self
            .conn
            .prepare_cached(FIND_FOLDER_SQL)?
            .query_row(params![folder_id, user_id], |row| row.get(0))
            .optional()?;
        if folder.is_none() {
            // Drop do `tx` faz ROLLBACK; nada foi escrito.
            return Ok(None);
        }

        // `String(title || 'Fonte sem título').trim().slice(0, 120)`: o
        // fallback vale antes do trim, então um título só de espaços fica "".
        let raw_title = if input.title.is_empty() {
            "Fonte sem título"
        } else {
            input.title.as_str()
        };
        let title = js_slice(raw_title.trim(), 120);
        let source_type = non_empty(input.source_type.as_deref().unwrap_or("texto"), "texto");
        let content = js_slice(&input.content, 120_000);
        let selected = input.selected != Some(false);
        let id = match &input.id {
            Some(id) if !id.is_empty() => id.clone(),
            _ => self.generate_id("src")?,
        };
        let source = NotebookSource {
            id,
            folder_id: folder_id.to_owned(),
            user_id: user_id.to_owned(),
            title,
            source_type,
            content,
            selected,
            created_at: input.now.clone(),
        };

        self.conn.execute(
            INSERT_SOURCE_SQL,
            params![
                &source.id,
                &source.folder_id,
                &source.user_id,
                &source.title,
                &source.source_type,
                &source.content,
                if source.selected { 1_i64 } else { 0_i64 },
                &source.created_at
            ],
        )?;
        self.conn
            .prepare_cached(TOUCH_FOLDER_SQL)?
            .execute(params![&input.now, folder_id, user_id])?;
        tx.commit()?;
        Ok(Some(source))
    }

    /// `toggleSourceSelected`: `changes > 0`.
    pub fn toggle_source_selected(
        &self,
        user_id: &str,
        folder_id: &str,
        source_id: &str,
        selected: bool,
    ) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let changes = self
            .conn
            .prepare_cached(UPDATE_SOURCE_SELECTED_SQL)?
            .execute(params![
                if selected { 1_i64 } else { 0_i64 },
                source_id,
                folder_id,
                user_id
            ])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    /// `deleteSource`: `changes > 0`.
    pub fn delete_source(
        &self,
        user_id: &str,
        folder_id: &str,
        source_id: &str,
    ) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let changes = self
            .conn
            .prepare_cached(DELETE_SOURCE_SQL)?
            .execute(params![source_id, folder_id, user_id])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    /// `generateDeliverable`: monta título/conteúdo a partir das fontes
    /// selecionadas (mesmo texto do Node) e insere. Pasta inexistente viola a
    /// FK, como no Node.
    pub fn create_deliverable(
        &self,
        user_id: &str,
        folder_id: &str,
        input: &CreateDeliverableInput,
    ) -> Result<NotebookDeliverable, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let sources: Vec<NotebookSource> = {
            let mut stmt = self.conn.prepare_cached(LIST_SOURCES_SQL)?;
            let rows = stmt.query_map(params![folder_id, user_id], map_source)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
        let selected: Vec<&NotebookSource> =
            sources.iter().filter(|source| source.selected).collect();
        let joined_titles = selected
            .iter()
            .map(|source| source.title.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let source_titles = if joined_titles.is_empty() {
            "Fontes gerais".to_owned()
        } else {
            joined_titles
        };
        let snippet = selected
            .iter()
            .take(3)
            .enumerate()
            .map(|(index, source)| {
                format!(
                    "[{}] {}: {}",
                    index + 1,
                    source.title,
                    js_slice(&source.content, 160)
                )
            })
            .collect::<Vec<_>>()
            .join("\n");

        let kind = input.kind.as_str();
        // `(customTitle || map[kind] || 'Entrega da Pasta')`: string vazia cai
        // no próximo fallback, mas uma string só de espaços é mantida (vira "").
        let raw_title = match input.title.as_deref() {
            Some(title) if !title.is_empty() => title,
            _ => deliverable_title(kind),
        };
        let title = js_slice(raw_title.trim(), 120);
        let content = if kind == "audio_overview" {
            format!(
                "Roteiro conversacional gerado a partir de ({source_titles}):\n\n\
                 Olá! Separei os principais pontos das suas fontes:\n{snippet}"
            )
        } else if snippet.is_empty() {
            format!(
                "{title} baseado em ({source_titles}):\n\n\
                 Adicione fontes para enriquecer esta entrega."
            )
        } else {
            format!("{title} baseado em ({source_titles}):\n\n{snippet}")
        };

        let id = match &input.id {
            Some(id) if !id.is_empty() => id.clone(),
            _ => self.generate_id("del")?,
        };
        let deliverable = NotebookDeliverable {
            id,
            folder_id: folder_id.to_owned(),
            user_id: user_id.to_owned(),
            kind: kind.to_owned(),
            title,
            content,
            created_at: input.now.clone(),
        };
        self.conn.execute(
            INSERT_DELIVERABLE_SQL,
            params![
                &deliverable.id,
                &deliverable.folder_id,
                &deliverable.user_id,
                &deliverable.kind,
                &deliverable.title,
                &deliverable.content,
                &deliverable.created_at
            ],
        )?;
        tx.commit()?;
        Ok(deliverable)
    }

    /// Timestamp ISO-8601 com milissegundos (mesmo formato de `nowIso()`).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Id opaco no formato do Node (`<prefixo>_<12 caracteres>`).
    pub fn generate_id(&self, prefix: &str) -> Result<String, StorageError> {
        let suffix: String = self.conn.query_row(
            "SELECT substr(lower(hex(randomblob(6))), 1, 12)",
            [],
            |row| row.get(0),
        )?;
        Ok(format!("{prefix}_{suffix}"))
    }
}

fn map_folder(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotebookFolder> {
    Ok(NotebookFolder {
        id: row.get(0)?,
        user_id: row.get(1)?,
        name: row.get(2)?,
        color_hex: row.get(3)?,
        icon: row.get(4)?,
        description: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn map_source(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotebookSource> {
    Ok(NotebookSource {
        id: row.get(0)?,
        folder_id: row.get(1)?,
        user_id: row.get(2)?,
        title: row.get(3)?,
        source_type: row.get(4)?,
        content: row.get(5)?,
        selected: row.get::<_, i64>(6)? == 1,
        created_at: row.get(7)?,
    })
}

fn map_deliverable(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotebookDeliverable> {
    Ok(NotebookDeliverable {
        id: row.get(0)?,
        folder_id: row.get(1)?,
        user_id: row.get(2)?,
        kind: row.get(3)?,
        title: row.get(4)?,
        content: row.get(5)?,
        created_at: row.get(6)?,
    })
}

/// `(custom || map[kind] || 'Entrega da Pasta')` do Node.
fn deliverable_title(kind: &str) -> &'static str {
    match kind {
        "audio_overview" => "Resumo em Áudio",
        "plano_aula" => "Plano de Aula Estruturado",
        "mapa_mental" => "Mapa Mental de Tópicos",
        "flashcards" => "Cartões de Revisão",
        "quiz" => "Quiz Interativo",
        "slides" => "Roteiro de Slides",
        "pdf" => "Documento Resumo (PDF)",
        "planilha" => "Tabela Estruturada (Planilha)",
        "programa" => "Programa / Script Gerado",
        _ => "Entrega da Pasta",
    }
}

fn non_empty(value: &str, fallback: &str) -> String {
    if value.is_empty() {
        fallback.to_owned()
    } else {
        value.to_owned()
    }
}

/// `^#[0-9a-fA-F]{6}$`.
fn is_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|byte| byte.is_ascii_hexdigit())
}

/// `String.prototype.slice` por unidades UTF-16 (mesma semântica do Node).
///
/// Um par substituto cortado ao meio é descartado inteiro: o Rust não
/// representa o high surrogate isolado que o JS manteria.
pub fn js_slice(text: &str, max_units: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for character in text.chars() {
        let length = character.len_utf16();
        if units + length > max_units {
            break;
        }
        units += length;
        out.push(character);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::WritableDb;
    use tempfile::TempDir;

    const TEST_DDL: &str = r#"
CREATE TABLE assistant_folders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#38bdf8',
  icon TEXT NOT NULL DEFAULT 'folder',
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_folder_sources (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'texto',
  content TEXT NOT NULL,
  selected INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (folder_id) REFERENCES assistant_folders(id) ON DELETE CASCADE
);
CREATE TABLE assistant_folder_deliverables (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (folder_id) REFERENCES assistant_folders(id) ON DELETE CASCADE
);
"#;

    async fn test_db() -> (TempDir, WritableDb, NotebooksRepository) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let db = WritableDb::connect_for_test(&path).await.unwrap();
        for statement in TEST_DDL.split(';') {
            if statement.trim().is_empty() {
                continue;
            }
            sqlx::query(statement).execute(db.pool()).await.unwrap();
        }
        let repo = NotebooksRepository::writable(db.path()).unwrap();
        (dir, db, repo)
    }

    fn folder_input(id: &str) -> CreateFolderInput {
        CreateFolderInput {
            id: Some(id.to_owned()),
            name: "Aula".to_owned(),
            color_hex: Some("#abcdef".to_owned()),
            icon: Some("book".to_owned()),
            description: Some("desc".to_owned()),
            now: "2026-01-01T00:00:00.000Z".to_owned(),
        }
    }

    fn source_input(id: &str) -> AddSourceInput {
        AddSourceInput {
            id: Some(id.to_owned()),
            title: "Capítulo".to_owned(),
            source_type: Some("texto".to_owned()),
            content: "conteúdo".to_owned(),
            selected: None,
            now: "2026-01-02T00:00:00.000Z".to_owned(),
        }
    }

    #[tokio::test]
    async fn cria_lista_e_apaga_pasta_com_cascata() {
        let (_dir, _db, repo) = test_db().await;
        let folder = repo.create_folder("ana", &folder_input("fld_1")).unwrap();
        assert_eq!(folder.name, "Aula");
        assert_eq!(repo.list_folders("ana").unwrap().len(), 1);
        assert!(repo
            .add_source("ana", "fld_1", &source_input("src_1"))
            .unwrap()
            .is_some());

        assert!(repo.delete_folder("ana", "fld_1").unwrap());
        assert!(repo.list_folders("ana").unwrap().is_empty());
        assert!(repo.list_sources("ana", "fld_1").unwrap().is_empty());
        assert!(!repo.delete_folder("ana", "fld_1").unwrap());
    }

    #[tokio::test]
    async fn add_source_de_pasta_ausente_nao_escreve() {
        let (_dir, _db, repo) = test_db().await;
        assert!(repo
            .add_source("ana", "fld_x", &source_input("src_x"))
            .unwrap()
            .is_none());
        let total: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM assistant_folder_sources", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(total, 0);
    }

    #[tokio::test]
    async fn defaults_truncamentos_e_validacao_de_cor() {
        let (_dir, _db, repo) = test_db().await;
        let folder = repo
            .create_folder(
                "ana",
                &CreateFolderInput {
                    name: "   ".to_owned(),
                    color_hex: Some("vermelho".to_owned()),
                    now: "2026-01-01T00:00:00.000Z".to_owned(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(folder.name, "Nova Pasta");
        assert_eq!(folder.color_hex, "#38bdf8");
        assert_eq!(folder.icon, "folder");

        let long_name = "á".repeat(100);
        let folder = repo
            .create_folder(
                "ana",
                &CreateFolderInput {
                    name: long_name,
                    now: "2026-01-01T00:00:00.000Z".to_owned(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(folder.name.chars().count(), 80);
    }

    #[tokio::test]
    async fn toggle_e_delete_de_fonte_respeitam_dono() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_folder("ana", &folder_input("fld_1")).unwrap();
        repo.add_source("ana", "fld_1", &source_input("src_1"))
            .unwrap();

        assert!(!repo
            .toggle_source_selected("carla", "fld_1", "src_1", false)
            .unwrap());
        assert!(repo
            .toggle_source_selected("ana", "fld_1", "src_1", false)
            .unwrap());
        assert!(!repo.list_sources("ana", "fld_1").unwrap()[0].selected);
        assert!(!repo.delete_source("carla", "fld_1", "src_1").unwrap());
        assert!(repo.delete_source("ana", "fld_1", "src_1").unwrap());
    }

    #[tokio::test]
    async fn entrega_resume_fontes_selecionadas() {
        let (_dir, _db, repo) = test_db().await;
        repo.create_folder("ana", &folder_input("fld_1")).unwrap();
        repo.add_source("ana", "fld_1", &source_input("src_1"))
            .unwrap();
        let mut hidden = source_input("src_2");
        hidden.title = "Oculta".to_owned();
        hidden.selected = Some(false);
        repo.add_source("ana", "fld_1", &hidden).unwrap();

        let deliverable = repo
            .create_deliverable(
                "ana",
                "fld_1",
                &CreateDeliverableInput {
                    kind: "quiz".to_owned(),
                    now: "2026-01-03T00:00:00.000Z".to_owned(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(deliverable.title, "Quiz Interativo");
        assert!(deliverable.content.contains("Capítulo"));
        assert!(!deliverable.content.contains("Oculta"));
        assert_eq!(
            repo.list_deliverables("ana", "fld_1").unwrap(),
            vec![deliverable]
        );
    }

    #[test]
    fn js_slice_conta_unidades_utf16() {
        assert_eq!(js_slice("áéíóú", 2), "áé");
        assert_eq!(js_slice("🚀x", 2), "🚀");
        assert_eq!(js_slice("🚀x", 3), "🚀x");
        assert_eq!(js_slice("abc", 10), "abc");
    }
}
