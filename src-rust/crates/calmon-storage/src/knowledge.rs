//! Repositório e regras puras do domínio `knowledge` (Fase 4/5, Lote G).
//!
//! Espelha `server/routes/knowledgeRouter.ts` (17 rotas) e as funções puras de
//! `src/services/brain/secondBrain.ts` usadas por elas:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`KnowledgeRepository::index_document`] | `POST /knowledge/index-text` |
//! | [`KnowledgeRepository::replace_documents`] | `POST /knowledge/index-folder` |
//! | [`KnowledgeRepository::delete_document`] | `DELETE /knowledge/documents/:name` |
//! | [`KnowledgeRepository::build_manual_memory`] + `create_memory` | `POST /brain/memories` |
//! | [`KnowledgeRepository::build_distilled_memory`] + `create_memory` | `POST /brain/distill` |
//! | [`KnowledgeRepository::update_memory`] | `PUT /brain/memories/:id` |
//! | [`KnowledgeRepository::delete_memory`] | `DELETE /brain/memories/:id` |
//! | [`KnowledgeRepository::save_settings`] | `PUT /brain/settings` |
//!
//! ## O que é persistido (mesmo `persistKnowledge`/`persistMemories` do Node)
//!
//! - `app_state_snapshots['knowledge_docs']` = lista completa de
//!   `serverState.knowledgeDocs` + espelho upsert-only de
//!   `knowledge_documents` (o `syncWorkspaceSnapshot` do Node também
//!   re-sincroniza `agents`/`skills`/`workflows`; essa parte continua no Node,
//!   que é dono desse estado).
//! - `app_state_snapshots['brain_memories']` = memórias cortadas em 300.
//! - `app_state_snapshots['security_flags']` = flags de segurança
//!   (`PUT /brain/settings`).
//!
//! Leituras usam [`crate::ReadOnlyDb`] em runtime; as escritas só abrem
//! conexão gravável sob lease (`writer`) ou em cópias de banco de teste
//! (`test-writable`), sempre com `BEGIN IMMEDIATE` (ADR-008).

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{Map, Value};

use crate::workflows::{js_len, js_slice, js_string, js_truthy};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Namespace de `serverState.knowledgeDocs` em `app_state_snapshots`.
pub const KNOWLEDGE_DOCS_NAMESPACE: &str = "knowledge_docs";
/// Outbox durável que projeta documentos do SQLite canônico no Worker RAG.
pub const KNOWLEDGE_RAG_OUTBOX_NAMESPACE: &str = "knowledge_rag_outbox";
/// Namespace de `serverState.brainMemories` em `app_state_snapshots`.
pub const BRAIN_MEMORIES_NAMESPACE: &str = "brain_memories";
/// Namespace das flags de segurança (`PUT /brain/settings`).
pub const SECURITY_FLAGS_NAMESPACE: &str = "security_flags";
/// `persistMemories` grava `brainMemories.slice(0, 300)`.
pub const MAX_PERSISTED_MEMORIES: usize = 300;
/// Dimensões do embedding determinístico do `secondBrain.ts`.
pub const EMBEDDING_DIMS: usize = 64;

/// `maintenanceRepo.ts:44-47` (`loadStateNamespace`).
pub const LOAD_STATE_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";

/// `maintenanceRepo.ts:31-38` (`saveStateNamespace`).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";

/// Upsert do espelho de `brainTransferRepo.ts:156-167` (`syncWorkspaceSnapshot`).
pub const UPSERT_KNOWLEDGE_DOC_SQL: &str = "INSERT INTO knowledge_documents \
     (name, category, file_type, content, chunks, size_bytes, indexed_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
     ON CONFLICT(name) DO UPDATE SET \
     category = excluded.category, file_type = excluded.file_type, \
     content = excluded.content, chunks = excluded.chunks, \
     size_bytes = excluded.size_bytes, indexed_at = excluded.indexed_at";

/// Dono da memória (sessão) usado nos campos `owner_*`.
#[derive(Debug, Clone, Copy)]
pub struct MemoryOwner<'a> {
    pub username: &'a str,
    pub display_name: &'a str,
}

/// Opções de `searchBrainMemories` (os mesmos filtros da query string).
#[derive(Debug, Clone, Default)]
pub struct MemorySearchOptions {
    pub layer: Option<String>,
    pub agent_role: Option<String>,
    pub username: Option<String>,
    pub pinned_only: bool,
    pub limit: Option<usize>,
}

/// Repositório do domínio `knowledge` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct KnowledgeRepository {
    conn: Connection,
}

impl KnowledgeRepository {
    /// Abre em modo READ-ONLY (runtime sem escrita).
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

    /// Timestamp ISO-8601 com milissegundos (mesmo formato de `nowIso()`).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Hex aleatório do próprio SQLite, como `crypto.randomBytes(n)`.
    pub fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    // ---------------------------------------------------------------- leitura

    fn load_namespace_raw(&self, namespace: &str) -> Result<Option<String>, StorageError> {
        Ok(self
            .conn
            .query_row(LOAD_STATE_SQL, [namespace], |row| row.get(0))
            .optional()?)
    }

    fn load_namespace_array(&self, namespace: &str) -> Result<Vec<Value>, StorageError> {
        let raw = self.load_namespace_raw(namespace)?;
        Ok(parse_namespace_array(raw.as_deref()))
    }

    /// `serverState.knowledgeDocs` como persistido.
    pub fn load_knowledge_docs(&self) -> Result<Vec<Value>, StorageError> {
        self.load_namespace_array(KNOWLEDGE_DOCS_NAMESPACE)
    }

    /// `serverState.brainMemories` como persistido (máximo 300).
    pub fn load_brain_memories(&self) -> Result<Vec<Value>, StorageError> {
        self.load_namespace_array(BRAIN_MEMORIES_NAMESPACE)
    }

    /// Flags de segurança persistidas (`{}` quando ausente).
    pub fn load_security_flags(&self) -> Result<Value, StorageError> {
        match self.load_namespace_raw(SECURITY_FLAGS_NAMESPACE)? {
            Some(raw) if !raw.is_empty() => {
                Ok(serde_json::from_str(&raw).unwrap_or_else(|_| Value::Object(Map::new())))
            }
            _ => Ok(Value::Object(Map::new())),
        }
    }

    // ---------------------------------------------------------------- escrita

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

    /// `persistKnowledge` (parte do domínio): snapshot completo + espelho
    /// upsert-only de TODOS os documentos em `knowledge_documents`.
    fn persist_knowledge(&self, docs: &[Value], now: &str) -> Result<(), StorageError> {
        self.save_namespace(KNOWLEDGE_DOCS_NAMESPACE, &Value::Array(docs.to_vec()), now)?;
        for doc in docs {
            self.upsert_knowledge_doc(doc, now)?;
        }
        Ok(())
    }

    fn upsert_knowledge_doc(&self, doc: &Value, now: &str) -> Result<(), StorageError> {
        let Some(name) = doc.get("name") else {
            return Ok(());
        };
        if !js_truthy(name) {
            return Ok(());
        }
        let content = content_string(doc);
        let chunks = match doc.get("chunks").filter(|value| js_truthy(value)) {
            Some(value) => js_number(value),
            None => (content_len(&content) as f64 / 650.0).ceil().max(1.0),
        };
        let size_bytes = match doc.get("size_bytes").filter(|value| js_truthy(value)) {
            Some(value) => js_number(value),
            None => content.len() as f64,
        };
        let indexed_at = match doc.get("indexed_at") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => now.to_owned(),
        };
        self.conn
            .prepare_cached(UPSERT_KNOWLEDGE_DOC_SQL)?
            .execute(params![
                js_string(name),
                doc_string_or(doc, "category", "geral"),
                doc_string_or(doc, "file_type", "md"),
                content,
                chunks,
                size_bytes,
                indexed_at
            ])?;
        Ok(())
    }

    /// `POST /knowledge/index-text`: monta o documento da rota (mesmos
    /// defaults, trims e cortes UTF-16 do Express).
    pub fn build_indexed_document(&self, body: &Value, now: &str) -> Value {
        let content = match body.get("content") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => String::new(),
        };
        let name = body_string_or(body, "doc_name", &format!("nota-{}.md", now_ms()));
        let mut map = Map::new();
        map.insert("name".to_owned(), Value::String(js_slice(name.trim(), 140)));
        map.insert(
            "category".to_owned(),
            Value::String(js_slice(
                body_string_or(body, "category", "anotacoes").trim(),
                60,
            )),
        );
        map.insert(
            "chunks".to_owned(),
            Value::from((js_len(&content) as f64 / 650.0).ceil().max(1.0) as i64),
        );
        map.insert("size_bytes".to_owned(), Value::from(content.len() as i64));
        map.insert("file_type".to_owned(), Value::String("md".to_owned()));
        map.insert("indexed_at".to_owned(), Value::String(now.to_owned()));
        map.insert("content".to_owned(), Value::String(content));
        Value::Object(map)
    }

    /// `POST /knowledge/index-text`: insere no início (substituindo o mesmo
    /// `name`) e persiste snapshot + espelho.
    pub fn index_document(&self, doc: &Value, now: &str) -> Result<Value, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut docs = self.load_knowledge_docs()?;
        let name = doc.get("name").cloned().unwrap_or(Value::Null);
        docs.retain(|existing| existing.get("name") != Some(&name));
        docs.insert(0, doc.clone());
        self.persist_knowledge(&docs, now)?;
        tx.commit()?;
        Ok(doc.clone())
    }

    /// `POST /knowledge/index-folder`: insere cada documento no início
    /// (substituindo o mesmo `name`, na ordem recebida) e persiste uma única vez
    /// o snapshot + espelho, como o `persistKnowledge()` do Express.
    pub fn replace_documents(&self, incoming: &[Value], now: &str) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut docs = self.load_knowledge_docs()?;
        for doc in incoming {
            let name = doc.get("name").cloned().unwrap_or(Value::Null);
            docs.retain(|existing| existing.get("name") != Some(&name));
            docs.insert(0, doc.clone());
        }
        self.persist_knowledge(&docs, now)?;
        tx.commit()?;
        Ok(())
    }

    /// `DELETE /knowledge/documents/:name`: remove do snapshot e re-espelha os
    /// restantes (upsert-only: a linha removida permanece em
    /// `knowledge_documents`, quirk atual do Node).
    pub fn delete_document(&self, name: &str, now: &str) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut docs = self.load_knowledge_docs()?;
        docs.retain(|doc| doc.get("name").and_then(Value::as_str) != Some(name));
        self.persist_knowledge(&docs, now)?;
        tx.commit()?;
        Ok(())
    }

    /// Persiste o documento e a operação vetorial na mesma transação SQLite.
    /// O Worker é apenas uma projeção; sua indisponibilidade não perde a tarefa.
    pub fn index_document_with_rag(
        &self,
        doc: &Value,
        rag_event: &Value,
        now: &str,
    ) -> Result<Value, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut docs = self.load_knowledge_docs()?;
        let name = doc.get("name").cloned().unwrap_or(Value::Null);
        docs.retain(|existing| existing.get("name") != Some(&name));
        docs.insert(0, doc.clone());
        self.persist_knowledge(&docs, now)?;
        self.enqueue_rag_events(&[rag_event.clone()], now)?;
        tx.commit()?;
        Ok(doc.clone())
    }

    /// Substitui/atualiza os documentos de uma pasta e agenda os espelhos RAG
    /// atomicamente com o snapshot documental.
    pub fn replace_documents_with_rag(
        &self,
        incoming: &[Value],
        rag_events: &[Value],
        now: &str,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut docs = self.load_knowledge_docs()?;
        for doc in incoming {
            let name = doc.get("name").cloned().unwrap_or(Value::Null);
            docs.retain(|existing| existing.get("name") != Some(&name));
            docs.insert(0, doc.clone());
        }
        self.persist_knowledge(&docs, now)?;
        self.enqueue_rag_events(rag_events, now)?;
        tx.commit()?;
        Ok(())
    }

    /// Remove o documento e agenda a exclusão vetorial na mesma transação.
    pub fn delete_document_with_rag(
        &self,
        name: &str,
        rag_event: &Value,
        now: &str,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut docs = self.load_knowledge_docs()?;
        docs.retain(|doc| doc.get("name").and_then(Value::as_str) != Some(name));
        self.persist_knowledge(&docs, now)?;
        self.enqueue_rag_events(&[rag_event.clone()], now)?;
        tx.commit()?;
        Ok(())
    }

    /// Agenda uma operação legada de RAG sem modificar o documento canônico.
    pub fn queue_rag_event(&self, event: &Value, now: &str) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.enqueue_rag_events(&[event.clone()], now)?;
        tx.commit()?;
        Ok(())
    }

    /// Retorna a fila durável pendente, mais antiga primeiro.
    /// Diferente dos snapshots legados, JSON inválido não vira fila vazia:
    /// isso impediria a perda silenciosa de operações ainda não entregues.
    pub fn load_rag_outbox(&self) -> Result<Vec<Value>, StorageError> {
        let Some(raw) = self.load_namespace_raw(KNOWLEDGE_RAG_OUTBOX_NAMESPACE)? else {
            return Ok(Vec::new());
        };
        match serde_json::from_str::<Value>(&raw)? {
            Value::Array(events) => Ok(events),
            _ => Err(StorageError::InvalidData(
                "Snapshot knowledge_rag_outbox deve ser um array JSON.".to_owned(),
            )),
        }
    }

    /// Confirma a entrega de um evento. Repetir o ACK é seguro.
    pub fn ack_rag_outbox_event(&self, id: &str, now: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut events = self.load_rag_outbox()?;
        let before = events.len();
        events.retain(|event| event.get("id").and_then(Value::as_str) != Some(id));
        let removed = events.len() != before;
        if removed {
            self.save_namespace(KNOWLEDGE_RAG_OUTBOX_NAMESPACE, &Value::Array(events), now)?;
        }
        tx.commit()?;
        Ok(removed)
    }

    /// Registra falha sem descartar a operação; a próxima chamada poderá tentar
    /// novamente após reinício ou indisponibilidade temporária do Worker.
    pub fn mark_rag_outbox_event_failed(
        &self,
        id: &str,
        error: &str,
        now: &str,
    ) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut events = self.load_rag_outbox()?;
        let mut updated = false;
        for event in &mut events {
            if event.get("id").and_then(Value::as_str) == Some(id) {
                if let Some(map) = event.as_object_mut() {
                    let attempts = map.get("attempts").and_then(Value::as_u64).unwrap_or(0);
                    map.insert(
                        "attempts".to_owned(),
                        Value::from(attempts.saturating_add(1)),
                    );
                    map.insert(
                        "last_error".to_owned(),
                        Value::String(error.chars().take(500).collect()),
                    );
                    map.insert("last_attempt_at".to_owned(), Value::String(now.to_owned()));
                    updated = true;
                }
                break;
            }
        }
        if updated {
            self.save_namespace(KNOWLEDGE_RAG_OUTBOX_NAMESPACE, &Value::Array(events), now)?;
        }
        tx.commit()?;
        Ok(updated)
    }

    fn enqueue_rag_events(&self, incoming: &[Value], now: &str) -> Result<(), StorageError> {
        if incoming.is_empty() {
            return Ok(());
        }
        let mut events = self.load_rag_outbox()?;
        for event in incoming {
            let workspace = event.get("workspace_slug").and_then(Value::as_str);
            let source = event.get("source_ref").and_then(Value::as_str);
            if let (Some(workspace), Some(source)) = (workspace, source) {
                // A operação mais recente de uma fonte substitui as antigas
                // ainda pendentes; evita reindexar conteúdo já superado.
                events.retain(|pending| {
                    pending.get("workspace_slug").and_then(Value::as_str) != Some(workspace)
                        || pending.get("source_ref").and_then(Value::as_str) != Some(source)
                });
            }
            let mut item = event.as_object().cloned().unwrap_or_default();
            item.insert(
                "id".to_owned(),
                Value::String(format!("rag_{}", self.random_hex(12)?)),
            );
            item.insert("created_at".to_owned(), Value::String(now.to_owned()));
            item.insert("attempts".to_owned(), Value::from(0));
            item.insert("last_error".to_owned(), Value::Null);
            events.push(Value::Object(item));
        }
        self.save_namespace(KNOWLEDGE_RAG_OUTBOX_NAMESPACE, &Value::Array(events), now)
    }

    /// `persistMemories`: grava as primeiras 300 memórias.
    pub fn save_memories(&self, memories: &[Value], now: &str) -> Result<(), StorageError> {
        let trimmed: Vec<Value> = memories
            .iter()
            .take(MAX_PERSISTED_MEMORIES)
            .cloned()
            .collect();
        self.save_namespace(BRAIN_MEMORIES_NAMESPACE, &Value::Array(trimmed), now)
    }

    /// Insere a memória no início e persiste.
    pub fn create_memory(&self, memory: &Value, now: &str) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut memories = self.load_brain_memories()?;
        memories.insert(0, memory.clone());
        self.save_memories(&memories, now)?;
        tx.commit()?;
        Ok(())
    }

    /// `PUT /brain/memories/:id`: só o dono (`owner_user_id === actor`) edita.
    /// Aplica apenas campos do tipo esperado, recalcula o embedding e persiste.
    pub fn update_memory(
        &self,
        id: &str,
        actor: &str,
        body: &Value,
        now: &str,
    ) -> Result<Option<Value>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let mut memories = self.load_brain_memories()?;
        let Some(index) = memories.iter().position(|memory| {
            memory.get("id").and_then(Value::as_str) == Some(id)
                && memory.get("owner_user_id").and_then(Value::as_str) == Some(actor)
        }) else {
            return Ok(None);
        };

        {
            let Some(memory) = memories[index].as_object_mut() else {
                return Ok(None);
            };
            if let Some(Value::String(title)) = body.get("title") {
                let trimmed = title.trim();
                if !trimmed.is_empty() {
                    memory.insert("title".to_owned(), Value::String(trimmed.to_owned()));
                }
            }
            if let Some(Value::String(content)) = body.get("content") {
                let trimmed = content.trim();
                if !trimmed.is_empty() {
                    memory.insert("content".to_owned(), Value::String(trimmed.to_owned()));
                }
            }
            if let Some(Value::String(layer)) = body.get("layer") {
                if matches!(layer.as_str(), "private" | "agent" | "household") {
                    memory.insert("layer".to_owned(), Value::String(layer.clone()));
                }
            }
            if let Some(Value::Bool(pinned)) = body.get("pinned") {
                memory.insert("pinned".to_owned(), Value::Bool(*pinned));
            }
            if let Some(Value::Array(tags)) = body.get("tags") {
                memory.insert(
                    "tags".to_owned(),
                    Value::Array(clean_tags(tags).into_iter().map(Value::String).collect()),
                );
            }
            let title = memory_string(memory, "title");
            let content = memory_string(memory, "content");
            let tags = memory_tags(memory);
            memory.insert(
                "embedding".to_owned(),
                embedding_value(&compute_text_embedding(
                    &format!("{title} {content} {}", tags.join(" ")),
                    EMBEDDING_DIMS,
                )),
            );
            memory.insert("updated_at".to_owned(), Value::String(now.to_owned()));
        }

        let updated = memories[index].clone();
        self.save_memories(&memories, now)?;
        tx.commit()?;
        Ok(Some(updated))
    }

    /// `DELETE /brain/memories/:id`: só o dono pode apagar, mas o filtro
    /// subsequente remove TODAS as memórias com o mesmo id (como o Node).
    pub fn delete_memory(&self, id: &str, actor: &str, now: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let memories = self.load_brain_memories()?;
        let owned = memories.iter().any(|memory| {
            memory.get("id").and_then(Value::as_str) == Some(id)
                && memory.get("owner_user_id").and_then(Value::as_str) == Some(actor)
        });
        if !owned {
            return Ok(false);
        }
        let remaining: Vec<Value> = memories
            .into_iter()
            .filter(|memory| memory.get("id").and_then(Value::as_str) != Some(id))
            .collect();
        self.save_memories(&remaining, now)?;
        tx.commit()?;
        Ok(true)
    }

    /// `PUT /brain/settings`: persiste o objeto completo de flags de segurança.
    pub fn save_settings(&self, flags: &Value, now: &str) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.save_namespace(SECURITY_FLAGS_NAMESPACE, flags, now)?;
        tx.commit()?;
        Ok(())
    }

    // ------------------------------------------------------------ construção

    /// `POST /brain/memories`: monta o objeto da rota (ordem das chaves do
    /// literal do Express).
    pub fn build_manual_memory(
        &self,
        body: &Value,
        owner: &MemoryOwner<'_>,
        id: &str,
        now: &str,
    ) -> Value {
        let title = body_string(body, "title").trim().to_owned();
        let content = body_string(body, "content").trim().to_owned();
        let layer_raw = body_string_or(body, "layer", "private");
        let layer = match layer_raw.as_str() {
            "household" | "agent" => layer_raw,
            _ => "private".to_owned(),
        };
        let tags = match body.get("tags") {
            Some(Value::Array(items)) => clean_tags(items),
            _ => Vec::new(),
        };
        let embedding_text = format!("{title} {content} {}", tags.join(" "));
        let mut map = Map::new();
        map.insert("id".to_owned(), Value::String(id.to_owned()));
        map.insert("title".to_owned(), Value::String(title));
        map.insert("content".to_owned(), Value::String(content));
        map.insert("layer".to_owned(), Value::String(layer));
        map.insert(
            "owner_user_id".to_owned(),
            Value::String(owner.username.to_owned()),
        );
        map.insert(
            "owner_name".to_owned(),
            Value::String(owner.display_name.to_owned()),
        );
        map.insert("agent_role".to_owned(), optional_string(body, "agent_role"));
        map.insert("agent_name".to_owned(), optional_string(body, "agent_name"));
        map.insert(
            "source_kind".to_owned(),
            match body.get("source_kind") {
                Some(value) if js_truthy(value) => value.clone(),
                _ => Value::String("manual".to_owned()),
            },
        );
        map.insert(
            "source_label".to_owned(),
            Value::String(body_string_or(
                body,
                "source_label",
                &format!("Adicionado por {}", owner.display_name),
            )),
        );
        map.insert("source_url".to_owned(), optional_string(body, "source_url"));
        map.insert(
            "tags".to_owned(),
            Value::Array(tags.into_iter().map(Value::String).collect()),
        );
        map.insert(
            "pinned".to_owned(),
            Value::Bool(body.get("pinned").map(js_truthy).unwrap_or(false)),
        );
        map.insert("confidence".to_owned(), json_number(0.96));
        map.insert(
            "embedding".to_owned(),
            embedding_value(&compute_text_embedding(&embedding_text, EMBEDDING_DIMS)),
        );
        map.insert("created_at".to_owned(), Value::String(now.to_owned()));
        map.insert("updated_at".to_owned(), Value::String(now.to_owned()));
        Value::Object(map)
    }

    /// `POST /brain/distill`: porta de `distillConversationToMemory` com o
    /// `{...distilled, id, created_at, updated_at}` do handler.
    pub fn build_distilled_memory(
        &self,
        body: &Value,
        owner: &MemoryOwner<'_>,
        id: &str,
        now: &str,
    ) -> Value {
        let prompt = body_string(body, "prompt").trim().to_owned();
        let answer = body_string(body, "answer").trim().to_owned();
        let agent_role = body
            .get("agent_role")
            .filter(|value| js_truthy(value))
            .map(js_string);
        let agent_name = body
            .get("agent_name")
            .filter(|value| js_truthy(value))
            .map(js_string);
        let sources = match body.get("sources") {
            Some(Value::Array(items)) => Some(items.clone()),
            _ => None,
        };
        let layer = match body.get("layer") {
            Some(value) if js_truthy(value) => Some(value.clone()),
            _ => None,
        };

        let distilled = distill_conversation_to_memory(DistillInput {
            prompt: if prompt.is_empty() {
                js_slice(&answer, 60)
            } else {
                prompt.clone()
            },
            answer: if answer.is_empty() { prompt } else { answer },
            owner_user_id: owner.username.to_owned(),
            owner_name: owner.display_name.to_owned(),
            agent_role,
            agent_name,
            sources,
            layer,
        });

        let mut map = distilled;
        map.insert("id".to_owned(), Value::String(id.to_owned()));
        map.insert("created_at".to_owned(), Value::String(now.to_owned()));
        map.insert("updated_at".to_owned(), Value::String(now.to_owned()));
        Value::Object(map)
    }
}

/// Entrada de [`distill_conversation_to_memory`].
#[derive(Debug, Clone)]
pub struct DistillInput {
    pub prompt: String,
    pub answer: String,
    pub owner_user_id: String,
    pub owner_name: String,
    pub agent_role: Option<String>,
    pub agent_name: Option<String>,
    pub sources: Option<Vec<Value>>,
    pub layer: Option<Value>,
}

const STOPWORDS: &[&str] = &[
    "a", "o", "e", "de", "do", "da", "dos", "das", "em", "no", "na", "nos", "nas", "um", "uma",
    "para", "por", "com", "sem", "que", "se", "como", "mais", "muito", "the", "and", "for", "with",
    "from", "that", "this", "are", "was", "were",
];

/// `tokenizeSemanticText` do `secondBrain.ts`.
pub fn tokenize_semantic_text(text: &str) -> Vec<String> {
    let folded = fold_diacritics(&text.to_lowercase());
    let mut cleaned = String::with_capacity(folded.len());
    for character in folded.chars() {
        if character.is_ascii_alphanumeric()
            || character == '_'
            || character == '-'
            || character.is_whitespace()
        {
            cleaned.push(character);
        } else {
            cleaned.push(' ');
        }
    }
    cleaned
        .split_whitespace()
        .filter(|token| js_len(token) >= 2 && !STOPWORDS.contains(token))
        .map(str::to_owned)
        .collect()
}

/// `text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')`.
///
/// Mesma aproximação dos outros domínios: remove marcas combinantes e dobra
/// letras latinas decomponíveis (o workspace não tem `unicode-normalization`).
pub fn fold_diacritics(text: &str) -> String {
    text.chars()
        .filter(|character| !('\u{0300}'..='\u{036f}').contains(character))
        .map(|character| match character {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
            'ď' => 'd',
            'é' | 'è' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' => 'h',
            'í' | 'ì' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' => 's',
            'ţ' | 'ť' => 't',
            'ú' | 'ù' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            other => other,
        })
        .collect()
}

/// `computeTextEmbedding` (FNV-1a de 32 bits + trigramas, normalizado).
pub fn compute_text_embedding(text: &str, dims: usize) -> Vec<f64> {
    let mut vector = vec![0.0_f64; dims];
    let tokens = tokenize_semantic_text(text);
    if tokens.is_empty() {
        return vector;
    }
    for token in &tokens {
        let mut hash: i32 = 2166136261_u32 as i32;
        for unit in token.encode_utf16() {
            hash ^= i32::from(unit);
            hash = hash.wrapping_mul(16777619);
        }
        let index = (i64::from(hash).unsigned_abs() % dims as u64) as usize;
        vector[index] += 1.4;

        if js_len(token) >= 4 {
            let chars: Vec<char> = token.chars().collect();
            for start in 0..=chars.len() - 3 {
                let trigram: String = chars[start..start + 3].iter().collect();
                let mut tri_hash: i32 = 2166136261_u32 as i32;
                for unit in trigram.encode_utf16() {
                    tri_hash ^= i32::from(unit);
                    tri_hash = tri_hash.wrapping_mul(16777619);
                }
                let index = (i64::from(tri_hash).unsigned_abs() % dims as u64) as usize;
                vector[index] += 0.45;
            }
        }
    }
    let magnitude = vector.iter().map(|value| value * value).sum::<f64>().sqrt();
    if magnitude == 0.0 {
        return vector;
    }
    vector
        .iter()
        .map(|value| js_to_fixed(value / magnitude, 6))
        .collect()
}

/// `cosineSimilarity`: 0 quando vazio, tamanhos diferentes ou norma zero.
pub fn cosine_similarity(left: &[f64], right: &[f64]) -> f64 {
    if left.is_empty() || left.len() != right.len() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut norm_left = 0.0;
    let mut norm_right = 0.0;
    for (a, b) in left.iter().zip(right) {
        dot += a * b;
        norm_left += a * a;
        norm_right += b * b;
    }
    if norm_left == 0.0 || norm_right == 0.0 {
        return 0.0;
    }
    dot / (norm_left.sqrt() * norm_right.sqrt())
}

/// `Number(value.toFixed(digits))` (mesma técnica do notebooks).
pub fn js_to_fixed(value: f64, digits: usize) -> f64 {
    if !value.is_finite() {
        return value;
    }
    format!("{value:.precision$}", precision = digits)
        .parse::<f64>()
        .unwrap_or(value)
}

/// Serializa um `f64` como o `JSON.stringify` do JS faria: inteiros sem
/// `.0` (o serde_json emitiria `1.0` e divergiria do `1` do Node).
pub fn json_number(value: f64) -> Value {
    if value.is_finite() && value.fract() == 0.0 && value.abs() < 9.007_199_254_740_992e15 {
        return Value::Number(serde_json::Number::from(value as i64));
    }
    serde_json::Number::from_f64(value)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// Converte um embedding em array JSON com números no formato do JS.
pub fn embedding_value(values: &[f64]) -> Value {
    Value::Array(values.iter().copied().map(json_number).collect())
}

/// `canUserReadMemory` do `secondBrain.ts`.
pub fn can_user_read_memory(memory: &Value, username: &str) -> bool {
    let layer = memory.get("layer").and_then(Value::as_str).unwrap_or("");
    let owner = memory
        .get("owner_user_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    if layer == "household" {
        return true;
    }
    if owner == username {
        return true;
    }
    if owner == "system" || owner == "admin" {
        return layer != "private" || username == "admin";
    }
    false
}

/// `searchBrainMemories`: mesma visibilidade, filtros, score e ordenação.
pub fn search_brain_memories(
    memories: &[Value],
    query: &str,
    options: &MemorySearchOptions,
) -> Vec<Value> {
    let layer = options.layer.as_deref().unwrap_or("all");
    let username = options.username.as_deref().unwrap_or("admin");
    let limit = options.limit.unwrap_or(30);
    let trimmed = query.trim();

    let mut visible: Vec<&Value> = memories
        .iter()
        .filter(|memory| {
            if !can_user_read_memory(memory, username) {
                return false;
            }
            if layer != "all" && memory.get("layer").and_then(Value::as_str) != Some(layer) {
                return false;
            }
            if let Some(role) = options.agent_role.as_deref() {
                if role != "all" && memory.get("agent_role").and_then(Value::as_str) != Some(role) {
                    return false;
                }
            }
            if options.pinned_only && !memory.get("pinned").map(js_truthy).unwrap_or(false) {
                return false;
            }
            true
        })
        .collect();

    if trimmed.is_empty() {
        visible.sort_by(|a, b| {
            let pinned_a = a.get("pinned").map(js_truthy).unwrap_or(false);
            let pinned_b = b.get("pinned").map(js_truthy).unwrap_or(false);
            if pinned_a != pinned_b {
                return if pinned_a {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Greater
                };
            }
            let updated_a = a.get("updated_at").and_then(Value::as_str).unwrap_or("");
            let updated_b = b.get("updated_at").and_then(Value::as_str).unwrap_or("");
            updated_b.cmp(updated_a)
        });
        return visible
            .into_iter()
            .take(limit)
            .map(|memory| {
                let score = if memory.get("pinned").map(js_truthy).unwrap_or(false) {
                    1.0
                } else {
                    0.88
                };
                hit(memory, json_number(score))
            })
            .collect();
    }

    let query_vector = compute_text_embedding(trimmed, EMBEDDING_DIMS);
    let query_tokens = tokenize_semantic_text(trimmed);
    let query_lower = trimmed.to_lowercase();

    let mut scored: Vec<(Value, f64)> = Vec::new();
    for memory in visible {
        let full_text = format!(
            "{} {} {} {}",
            memory_string_value(memory, "title"),
            memory_string_value(memory, "content"),
            memory_tags_value(memory).join(" "),
            memory_string_value(memory, "agent_name"),
        );
        let memory_vector = match memory.get("embedding").and_then(Value::as_array) {
            Some(items) if items.len() == query_vector.len() => {
                items.iter().map(value_as_f64).collect::<Vec<f64>>()
            }
            _ => compute_text_embedding(&full_text, EMBEDDING_DIMS),
        };
        let cosine = cosine_similarity(&query_vector, &memory_vector);
        let full_lower = full_text.to_lowercase();
        let exact_match = if full_lower.contains(&query_lower) {
            0.32
        } else {
            0.0
        };
        let token_hits = query_tokens
            .iter()
            .filter(|token| full_lower.contains(token.as_str()))
            .count();
        let token_ratio = if query_tokens.is_empty() {
            0.0
        } else {
            token_hits as f64 / query_tokens.len() as f64
        };
        let pinned_boost = if memory.get("pinned").map(js_truthy).unwrap_or(false) {
            0.06
        } else {
            0.0
        };
        let raw_score = cosine * 0.55 + token_ratio * 0.35 + exact_match + pinned_boost;
        if raw_score >= 0.14 || exact_match > 0.0 {
            scored.push((memory.clone(), js_to_fixed(raw_score.min(0.99), 3)));
        }
    }

    scored.sort_by(|(_, left), (_, right)| {
        right.partial_cmp(left).unwrap_or(std::cmp::Ordering::Equal)
    });
    scored
        .into_iter()
        .take(limit)
        .map(|(memory, score)| hit(&memory, json_number(score)))
        .collect()
}

fn hit(memory: &Value, score: Value) -> Value {
    let mut map = Map::new();
    map.insert("memory".to_owned(), memory.clone());
    map.insert("score".to_owned(), score);
    Value::Object(map)
}

/// `distillConversationToMemory` do `secondBrain.ts` (determinística, sem IA).
pub fn distill_conversation_to_memory(input: DistillInput) -> Map<String, Value> {
    let clean_prompt = collapse_whitespace(&input.prompt);
    let clean_answer = collapse_whitespace(&replace_code_blocks(&input.answer));

    let title_base = if js_len(&clean_prompt) > 68 {
        format!("{}...", js_slice(&clean_prompt, 65))
    } else {
        clean_prompt.clone()
    };
    let title = if title_base.is_empty() {
        format!(
            "Descoberta de {}",
            input.agent_name.as_deref().unwrap_or("Assistente")
        )
    } else {
        title_base
    };

    let excerpt = if js_len(&clean_answer) > 420 {
        format!("{}...", js_slice(&clean_answer, 417))
    } else {
        clean_answer
    };
    let has_web = input
        .sources
        .as_ref()
        .is_some_and(|items| !items.is_empty());
    let source_kind = if has_web {
        "web_search"
    } else {
        "chat_research"
    };

    let mut auto_tags: Vec<String> = Vec::new();
    let mut push_tag = |tag: String| {
        if !tag.is_empty() && !auto_tags.contains(&tag) {
            auto_tags.push(tag);
        }
    };
    if let Some(role) = input.agent_role.as_deref() {
        push_tag(role.replace('_', "-"));
    }
    push_tag(if has_web { "pesquisa-web" } else { "conversa" }.to_owned());
    for token in tokenize_semantic_text(&clean_prompt).into_iter().take(3) {
        push_tag(token);
    }
    auto_tags.truncate(6);

    let layer = match input.layer {
        Some(value) if js_truthy(&value) => value,
        _ => {
            let is_agent = input
                .agent_role
                .as_deref()
                .is_some_and(|role| role != "calmon_master");
            Value::String(if is_agent { "agent" } else { "private" }.to_owned())
        }
    };

    let combined = format!("{title} {excerpt} {}", auto_tags.join(" "));
    let source_url = if has_web {
        input
            .sources
            .as_ref()
            .and_then(|items| items.first())
            .and_then(|item| item.get("url"))
            .filter(|value| js_truthy(value))
            .map(js_string)
            .map(Value::String)
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let assistant = input
        .agent_name
        .clone()
        .unwrap_or_else(|| "Assistente".to_owned());

    let mut map = Map::new();
    map.insert("title".to_owned(), Value::String(title));
    map.insert("content".to_owned(), Value::String(excerpt));
    map.insert("layer".to_owned(), layer);
    map.insert(
        "owner_user_id".to_owned(),
        Value::String(input.owner_user_id),
    );
    map.insert("owner_name".to_owned(), Value::String(input.owner_name));
    map.insert(
        "agent_role".to_owned(),
        input.agent_role.map(Value::String).unwrap_or(Value::Null),
    );
    map.insert(
        "agent_name".to_owned(),
        input.agent_name.map(Value::String).unwrap_or(Value::Null),
    );
    map.insert(
        "source_kind".to_owned(),
        Value::String(source_kind.to_owned()),
    );
    map.insert(
        "source_label".to_owned(),
        Value::String(if has_web {
            format!("Pesquisa Web · {assistant}")
        } else {
            format!("Destilado do Chat · {assistant}")
        }),
    );
    map.insert("source_url".to_owned(), source_url);
    map.insert(
        "tags".to_owned(),
        Value::Array(auto_tags.into_iter().map(Value::String).collect()),
    );
    map.insert("pinned".to_owned(), Value::Bool(false));
    map.insert(
        "confidence".to_owned(),
        json_number(if has_web { 0.94 } else { 0.86 }),
    );
    map.insert(
        "embedding".to_owned(),
        embedding_value(&compute_text_embedding(&combined, EMBEDDING_DIMS)),
    );
    map
}

/// `text.replace(/\s+/g, ' ').trim()`.
fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_space = false;
    for character in text.chars() {
        if character.is_whitespace() {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
        } else {
            out.push(character);
            in_space = false;
        }
    }
    out.trim().to_owned()
}

/// `text.replace(/```[\s\S]*?```/g, '[bloco técnico]')` (não-guloso).
fn replace_code_blocks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("```") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 3..];
        match after.find("```") {
            Some(end) => {
                out.push_str("[bloco técnico]");
                rest = &after[end + 3..];
            }
            None => {
                // Sem fechamento o regex não casa: mantém o restante literal.
                out.push_str(&rest[start..]);
                return out;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Converte um payload de snapshot em array (ausente/inválido → vazio,
/// como o `hydrateStateFromSqlite` que ignora payload não-array).
pub fn parse_namespace_array(raw: Option<&str>) -> Vec<Value> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    if raw.is_empty() {
        return Vec::new();
    }
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Array(items)) => items,
        _ => Vec::new(),
    }
}

/// `String(doc.content || '')`.
fn content_string(doc: &Value) -> String {
    match doc.get("content") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
}

/// `String.prototype.length` do conteúdo (unidades UTF-16).
fn content_len(content: &str) -> usize {
    js_len(content)
}

fn doc_string_or(doc: &Value, key: &str, fallback: &str) -> String {
    match doc.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

fn body_string(body: &Value, key: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
}

fn body_string_or(body: &Value, key: &str, fallback: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

fn optional_string(body: &Value, key: &str) -> Value {
    match body.get(key) {
        Some(value) if js_truthy(value) => Value::String(js_string(value)),
        _ => Value::Null,
    }
}

/// `tags.map(String).map(trim).filter(Boolean)`.
fn clean_tags(tags: &[Value]) -> Vec<String> {
    tags.iter()
        .map(|tag| js_string(tag).trim().to_owned())
        .filter(|tag| !tag.is_empty())
        .collect()
}

fn memory_string(map: &Map<String, Value>, key: &str) -> String {
    map.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

fn memory_tags(map: &Map<String, Value>) -> Vec<String> {
    map.get("tags")
        .and_then(Value::as_array)
        .map(|items| items.iter().map(js_string).collect())
        .unwrap_or_default()
}

fn memory_string_value(memory: &Value, key: &str) -> String {
    memory
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

fn memory_tags_value(memory: &Value) -> Vec<String> {
    memory
        .get("tags")
        .and_then(Value::as_array)
        .map(|items| items.iter().map(js_string).collect())
        .unwrap_or_default()
}

fn value_as_f64(value: &Value) -> f64 {
    value.as_f64().unwrap_or(0.0)
}

/// `POST /knowledge/search`: filtra por nome/conteúdo (query já minúscula),
/// corta em `limit` e monta `{doc_name, category, score, snippet}`.
pub fn search_knowledge_documents(docs: &[Value], query: &str, limit: usize) -> Vec<Value> {
    docs.iter()
        .filter(|doc| {
            if query.is_empty() {
                return true;
            }
            let name = doc
                .get("name")
                .map(js_string)
                .unwrap_or_default()
                .to_lowercase();
            let content = doc
                .get("content")
                .map(js_string)
                .unwrap_or_default()
                .to_lowercase();
            name.contains(query) || content.contains(query)
        })
        .take(limit)
        .map(|doc| {
            let mut map = Map::new();
            map.insert(
                "doc_name".to_owned(),
                Value::String(doc.get("name").map(js_string).unwrap_or_default()),
            );
            map.insert(
                "category".to_owned(),
                Value::String(doc.get("category").map(js_string).unwrap_or_default()),
            );
            map.insert(
                "score".to_owned(),
                serde_json::Number::from_f64(0.94)
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
            );
            map.insert(
                "snippet".to_owned(),
                Value::String(js_slice(
                    &doc.get("content").map(js_string).unwrap_or_default(),
                    600,
                )),
            );
            Value::Object(map)
        })
        .collect()
}

/// `Date.now()` do Node (ms desde a epoch).
fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

/// `Number(value)` do JS para os tipos que chegam em JSON.
pub fn js_number(value: &Value) -> f64 {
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
            if let Ok(parsed) = trimmed.parse::<f64>() {
                return parsed;
            }
            match trimmed {
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ => f64::NAN,
            }
        }
        Value::Array(items) => {
            let joined = items.iter().map(js_string).collect::<Vec<_>>().join(",");
            js_number(&Value::String(joined))
        }
        Value::Object(_) => f64::NAN,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        can_user_read_memory, compute_text_embedding, distill_conversation_to_memory, json_number,
        search_brain_memories, tokenize_semantic_text, DistillInput, KnowledgeRepository,
        MemoryOwner, MemorySearchOptions,
    };
    use crate::test_support::WritableDb;
    use serde_json::{json, Value};
    use tempfile::TempDir;

    const TEST_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS app_state_snapshots (
  namespace TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge_documents (
  name TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'geral',
  file_type TEXT NOT NULL DEFAULT 'md',
  content TEXT NOT NULL,
  chunks INTEGER NOT NULL DEFAULT 1,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT NOT NULL
);
"#;

    async fn test_db() -> (TempDir, WritableDb, KnowledgeRepository) {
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
        let repo = KnowledgeRepository::writable(db.path()).unwrap();
        (dir, db, repo)
    }

    fn doc(name: &str, content: &str, at: &str) -> Value {
        json!({
            "name": name,
            "category": "projeto",
            "chunks": 1,
            "size_bytes": content.len(),
            "file_type": "md",
            "indexed_at": at,
            "content": content,
        })
    }

    #[tokio::test]
    async fn rag_outbox_persiste_coalesce_falhas_e_ack() {
        let (_dir, _db, repo) = test_db().await;
        let document = doc("manual.md", "conteúdo canônico", "2026-12-31T00:00:00.000Z");
        let event = json!({
            "operation": "upsert",
            "workspace_slug": "u_owner",
            "source_ref": "manual.md",
            "content": "conteúdo canônico",
            "metadata": {"owner_user_id": "owner"}
        });

        repo.index_document_with_rag(&document, &event, "2026-12-31T00:00:00.000Z")
            .unwrap();
        let first = repo.load_rag_outbox().unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(repo.load_knowledge_docs().unwrap().len(), 1);

        // A operação mais recente para a mesma fonte substitui a pendente.
        repo.queue_rag_event(
            &json!({
                "operation": "delete",
                "workspace_slug": "u_owner",
                "source_ref": "manual.md"
            }),
            "2026-12-31T00:00:01.000Z",
        )
        .unwrap();
        let queued = repo.load_rag_outbox().unwrap();
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0]["operation"], "delete");

        let id = queued[0]["id"].as_str().unwrap().to_owned();
        assert!(repo
            .mark_rag_outbox_event_failed(&id, "worker offline", "2026-12-31T00:00:02.000Z",)
            .unwrap());
        assert_eq!(repo.load_rag_outbox().unwrap()[0]["attempts"], 1);
        assert!(repo
            .ack_rag_outbox_event(&id, "2026-12-31T00:00:03.000Z")
            .unwrap());
        assert!(repo.load_rag_outbox().unwrap().is_empty());
    }

    #[test]
    fn tokeniza_como_o_node() {
        assert_eq!(
            tokenize_semantic_text("Ação rápida, com_acento e teste-1!"),
            vec!["acao", "rapida", "com_acento", "teste-1"]
        );
        assert_eq!(tokenize_semantic_text("🚀"), Vec::<String>::new());
        assert_eq!(tokenize_semantic_text("de o a"), Vec::<String>::new());
    }

    #[test]
    fn embedding_e_deterministico_e_normalizado() {
        let first = compute_text_embedding("memória compartilhada da casa", 64);
        let second = compute_text_embedding("memória compartilhada da casa", 64);
        assert_eq!(first, second);
        assert_eq!(first.len(), 64);
        let magnitude = first.iter().map(|value| value * value).sum::<f64>().sqrt();
        assert!((magnitude - 1.0).abs() < 1e-4, "norma {magnitude}");
        assert_eq!(compute_text_embedding("", 64), vec![0.0; 64]);
    }

    #[test]
    fn embedding_de_token_curto_serializa_1_como_inteiro() {
        // "ab" não gera trigramas: o vetor normalizado tem exatamente 1.0.
        let embedding = compute_text_embedding("ab", 64);
        assert_eq!(embedding.iter().filter(|value| **value == 1.0).count(), 1);
        assert_eq!(json_number(1.0), json!(1));
        assert_eq!(json_number(0.0), json!(0));
        assert_eq!(json_number(0.94), json!(0.94));
    }

    #[test]
    fn visibilidade_de_memoria_espelha_o_node() {
        let household = json!({"layer":"household","owner_user_id":"outro"});
        let own = json!({"layer":"private","owner_user_id":"ana"});
        let admin_system = json!({"layer":"private","owner_user_id":"admin"});
        let system_agent = json!({"layer":"agent","owner_user_id":"system"});
        assert!(can_user_read_memory(&household, "ana"));
        assert!(can_user_read_memory(&own, "ana"));
        assert!(!can_user_read_memory(&own, "beto"));
        assert!(can_user_read_memory(&admin_system, "admin"));
        assert!(!can_user_read_memory(&admin_system, "ana"));
        assert!(can_user_read_memory(&system_agent, "ana"));
    }

    #[test]
    fn busca_de_memorias_filtra_score_e_ordena() {
        let memories = vec![
            json!({"id":"m1","title":"Receita de pão","content":"farinha e água","layer":"private","owner_user_id":"ana","tags":["casa"],"pinned":true,"updated_at":"2026-01-01T00:00:00.000Z","embedding":[]}),
            json!({"id":"m2","title":"Pão de queijo","content":"polvilho e queijo","layer":"household","owner_user_id":"maria","tags":[],"pinned":false,"updated_at":"2026-01-02T00:00:00.000Z"}),
            json!({"id":"m3","title":"Segredo","content":"pão","layer":"private","owner_user_id":"beto","tags":[],"pinned":false,"updated_at":"2026-01-03T00:00:00.000Z"}),
        ];
        let options = MemorySearchOptions {
            username: Some("ana".to_owned()),
            limit: Some(60),
            ..Default::default()
        };
        let all = search_brain_memories(&memories, "", &options);
        assert_eq!(all.len(), 2, "memória privada de outro usuário não aparece");
        assert_eq!(all[0]["memory"]["id"], "m1", "pinned primeiro");
        assert_eq!(all[0]["score"], json!(1));

        let hits = search_brain_memories(&memories, "pão", &options);
        assert_eq!(hits[0]["memory"]["id"], "m1");
        assert!(hits.iter().all(|hit| hit["memory"]["id"] != "m3"));
    }

    #[test]
    fn destilacao_e_deterministica_e_segue_o_node() {
        let distilled = distill_conversation_to_memory(DistillInput {
            prompt: "  Como   fazer pão?  ".to_owned(),
            answer: "```ts\nsegredo\n```\nUse farinha e água.".to_owned(),
            owner_user_id: "ana".to_owned(),
            owner_name: "Ana".to_owned(),
            agent_role: Some("calmon_master".to_owned()),
            agent_name: None,
            sources: None,
            layer: None,
        });
        let value = Value::Object(distilled);
        assert_eq!(value["title"], "Como fazer pão?");
        assert_eq!(value["content"], "[bloco técnico] Use farinha e água.");
        assert_eq!(value["layer"], "private");
        assert_eq!(value["source_kind"], "chat_research");
        assert_eq!(
            value["tags"],
            json!(["calmon-master", "conversa", "fazer", "pao"])
        );
        assert_eq!(value["confidence"], json!(0.86));
        assert!(value.get("id").is_none());
    }

    #[test]
    fn destilacao_com_fonte_web_marca_pesquisa() {
        let distilled = distill_conversation_to_memory(DistillInput {
            prompt: "pesquise".to_owned(),
            answer: "resultado".to_owned(),
            owner_user_id: "ana".to_owned(),
            owner_name: "Ana".to_owned(),
            agent_role: Some("researcher".to_owned()),
            agent_name: Some("Atlas".to_owned()),
            sources: Some(vec![json!({"title":"site","url":"https://x.example"})]),
            layer: Some(json!("household")),
        });
        let value = Value::Object(distilled);
        assert_eq!(value["layer"], "household");
        assert_eq!(value["source_kind"], "web_search");
        assert_eq!(value["source_url"], "https://x.example");
        assert_eq!(value["source_label"], "Pesquisa Web · Atlas");
        assert_eq!(value["confidence"], json!(0.94));
    }

    #[tokio::test]
    async fn index_e_delete_espelham_snapshot_e_tabela() {
        let (_dir, db, repo) = test_db().await;
        let first = doc("a.md", "conteúdo a", "2026-01-01T00:00:00.000Z");
        let second = doc("b.md", "conteúdo b", "2026-01-02T00:00:00.000Z");
        repo.index_document(&first, "2026-01-01T00:00:00.000Z")
            .unwrap();
        repo.index_document(&second, "2026-01-02T00:00:00.000Z")
            .unwrap();
        let replaced = doc("a.md", "novo a", "2026-01-03T00:00:00.000Z");
        repo.index_document(&replaced, "2026-01-03T00:00:00.000Z")
            .unwrap();

        let docs = repo.load_knowledge_docs().unwrap();
        assert_eq!(docs.len(), 2);
        assert_eq!(docs[0]["name"], "a.md");
        assert_eq!(docs[1]["name"], "b.md");

        repo.delete_document("a.md", "2026-01-04T00:00:00.000Z")
            .unwrap();
        assert_eq!(repo.load_knowledge_docs().unwrap().len(), 1);
        // Espelho upsert-only: a linha removida do snapshot permanece.
        let total: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM knowledge_documents", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(total, 2);
        let _ = db;
    }

    #[tokio::test]
    async fn replace_documents_persiste_em_lote_na_ordem_do_express() {
        let (_dir, _db, repo) = test_db().await;
        repo.index_document(
            &doc("existente.md", "x", "2026-01-01T00:00:00.000Z"),
            "2026-01-01T00:00:00.000Z",
        )
        .unwrap();
        let incoming = vec![
            doc("a.md", "conteúdo a", "2026-01-02T00:00:00.000Z"),
            doc("b.md", "conteúdo b", "2026-01-02T00:00:00.000Z"),
        ];
        repo.replace_documents(&incoming, "2026-01-02T00:00:00.000Z")
            .unwrap();
        let names: Vec<String> = repo
            .load_knowledge_docs()
            .unwrap()
            .into_iter()
            .map(|doc| doc["name"].as_str().unwrap().to_owned())
            .collect();
        // Cada documento entra no início: o último lido fica primeiro.
        assert_eq!(names, vec!["b.md", "a.md", "existente.md"]);
        let total: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM knowledge_documents", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(total, 3);
    }

    #[tokio::test]
    async fn memorias_persistem_no_maximo_300() {
        let (_dir, _db, repo) = test_db().await;
        for index in 0..305 {
            let memory = json!({"id": format!("m{index}"), "owner_user_id": "ana"});
            repo.create_memory(&memory, "2026-01-01T00:00:00.000Z")
                .unwrap();
        }
        let stored = repo.load_brain_memories().unwrap();
        assert_eq!(stored.len(), 300);
        assert_eq!(stored[0]["id"], "m304");
    }

    #[tokio::test]
    async fn update_e_delete_exigem_dono() {
        let (_dir, _db, repo) = test_db().await;
        let memory = json!({"id":"m1","title":"t","content":"c","tags":["a"],"pinned":false,"owner_user_id":"ana","updated_at":"x"});
        repo.create_memory(&memory, "2026-01-01T00:00:00.000Z")
            .unwrap();

        assert!(repo
            .update_memory(
                "m1",
                "beto",
                &json!({"title":"outro"}),
                "2026-01-02T00:00:00.000Z"
            )
            .unwrap()
            .is_none());
        assert!(!repo
            .delete_memory("m1", "beto", "2026-01-02T00:00:00.000Z")
            .unwrap());

        let updated = repo
            .update_memory(
                "m1",
                "ana",
                &json!({"title":"  novo  ","pinned":true,"layer":"household","tags":[" x ","", 1]}),
                "2026-01-02T00:00:00.000Z",
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated["title"], "novo");
        assert_eq!(updated["pinned"], true);
        assert_eq!(updated["layer"], "household");
        assert_eq!(updated["tags"], json!(["x", "1"]));
        assert_eq!(updated["updated_at"], "2026-01-02T00:00:00.000Z");
        assert!(updated["embedding"].as_array().unwrap().len() == 64);

        assert!(repo
            .delete_memory("m1", "ana", "2026-01-03T00:00:00.000Z")
            .unwrap());
        assert!(repo.load_brain_memories().unwrap().is_empty());
    }

    #[tokio::test]
    async fn settings_roundtrip() {
        let (_dir, _db, repo) = test_db().await;
        let flags = json!({"killSwitchActive": false, "brainAutoDistill": true});
        repo.save_settings(&flags, "2026-01-01T00:00:00.000Z")
            .unwrap();
        assert_eq!(repo.load_security_flags().unwrap(), flags);
    }

    #[test]
    fn owner_e_copy() {
        let owner = MemoryOwner {
            username: "ana",
            display_name: "Ana",
        };
        let copied = owner;
        assert_eq!(copied.username, "ana");
    }
}
